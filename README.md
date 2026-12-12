# Time-Aware Parallel Playwright Pipeline on Jenkins + EKS

> **Goal**: Reduce 16-hour Playwright test suite to ~60 minutes wall time using duration-based LPT bin packing across dynamically scaled Karpenter nodes.

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           CI Pipeline Flow                                   │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  git push / schedule / manual                                                │
│        │                                                                     │
│        ▼                                                                     │
│  ┌─────────────┐    ┌─────────────┐    ┌─────────────┐    ┌─────────────┐  │
│  │   PLAN      │───▶│    RUN      │───▶│   MERGE     │───▶│   LEARN     │  │
│  │  (1 pod)    │    │ (N pods)    │    │  (1 pod)    │    │  (1 pod)    │  │
│  └─────────────┘    └─────────────┘    └─────────────┘    └─────────────┘  │
│        │                   │                   │                   │         │
│        ▼                   ▼                   ▼                   ▼         │
│  • List tests        • Run shard        • Merge blob      • Update        │
│  • Load durations    • Upload blob      • HTML + JSON     • durations.json│
│  • LPT bin pack      • Failure artf.    • S3 + presign    • S3 (versioned)│
│  • Write shards.json                                                                 │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

## Components

| Component | Technology | Purpose |
|-----------|------------|---------|
| **Infrastructure** | Terraform + Helm | EKS, Karpenter, Jenkins, ECR, S3, IAM |
| **Planner** | TypeScript (Node.js) | LPT bin packing, CLI `pw-planner` |
| **Pipeline** | Jenkinsfile (scripted) | Plan → parallel Run → Merge → Learn |
| **Test Runner** | Playwright (TypeScript) | Chromium, blob reporter, failure artifacts |
| **Autoscaling** | Karpenter | Spot-preferred NodePool `ci`, scale-to-zero |
| **Artifacts** | S3 + IRSA | Blobs (3d), HTML reports (90d), durations (365d) |

## Quick Start

### Prerequisites

- AWS account with permissions for EKS, EC2, ECR, S3, IAM, Budgets
- Terraform ≥ 1.6, kubectl, helm, docker
- Node.js ≥ 20 (for planner development)

### 1. Configure Infrastructure

```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars with your values:
# - aws_account_id
# - tfstate_bucket_name (globally unique)
# - artifacts_bucket_name (globally unique)
# - jenkins_admin_password
# - alert_email
```

### 2. Deploy Infrastructure (Phased)

```bash
# Initialize backend first
cd backend && terraform init && terraform apply

# Initialize root module
cd ..
terraform init -backend-config="bucket=<your-tfstate-bucket>" \
  -backend-config="key=pw-ci/terraform.tfstate" \
  -backend-config="region=us-east-1" \
  -backend-config="dynamodb_table=pw-ci-tfstate-lock" \
  -backend-config="encrypt=true"

# Apply each layer (review plan first!)
terraform plan -target=module.network && terraform apply -target=module.network
terraform plan -target=module.ecr && terraform apply -target=module.ecr
terraform plan -target=module.eks && terraform apply -target=module.eks      # ~15 min
terraform plan -target=module.karpenter && terraform apply -target=module.karpenter
terraform plan -target=module.jenkins && terraform apply -target=module.jenkins
terraform plan -target=module.s3_iam && terraform apply -target=module.s3_iam
terraform plan -target=module.budget && terraform apply -target=module.budget
```

### 3. Verify Deployment

```bash
# Update kubeconfig
aws eks update-kubeconfig --name pw-ci-cluster --region us-east-1

# Check nodes
kubectl get nodes -L node-type,workload

# Check Karpenter
kubectl get pods -n karpenter
kubectl get nodepool,ec2nodeclass

# Access Jenkins
kubectl port-forward -n jenkins svc/jenkins 8080:8080
# http://localhost:8080 (admin / <password>)
```

### 4. Build & Push Test Image

```bash
# From project root
docker build -t <ecr-url>/pw-tests:v1.0.0 .
aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin <ecr-url>
docker push <ecr-url>/pw-tests:v1.0.0
```

### 5. Create `pw-ci` Service Account (for IRSA)

```bash
kubectl create sa pw-ci -n jenkins-agents
kubectl annotate sa pw-ci -n jenkins-agents eks.amazonaws.com/role-arn=<pw-ci-role-arn>
```

### 6. Run Phase 0 Baseline

```bash
./scripts/phase0-baseline.sh
```

### 7. Develop Planner (Optional Local Dev)

```bash
cd planner
npm install
npm run build
npm test
```

### 8. Trigger Pipeline

1. Open Jenkins UI
2. Configure pipeline job with this repo's `Jenkinsfile`
3. Build with Parameters → adjust if needed → Build

---

## Configuration

### Pipeline Parameters

| Parameter | Default | Description |
|-----------|---------|-------------|
| `TARGET_MINUTES` | 60 | Target wall time |
| `MAX_SHARDS` | 40 | Maximum parallel shards |
| `MODE` | `test` | `test` (per-test) or `file` (per-spec-file) |
| `PW_ARGS` | `` | Extra Playwright args (e.g., `--grep=@smoke`) |
| `BASELINE` | false | Fixed shard count to refresh durations only |

### Sizing Formula

```python
total_load_ms = sum(duration of every test)
N = ceil(total_load_ms / (target_ms * workers_per_pod * efficiency))
N = min(N, MAX_SHARDS)
```

- `workers_per_pod`: 1 (2 CPU, Chromium + ffmpeg)
- `efficiency`: 0.8 (headroom for startup, skew, retries)
- **Example**: 800 tests × 60s avg = 800 min total → N = ceil(800 / (60 × 1 × 0.8)) = 17 pods

### Pod Resources

| Pod Type | CPU | Memory | Ephemeral Storage |
|----------|-----|--------|-------------------|
| Shard | 2 (req/lim) | 8Gi/10Gi | 15Gi/20Gi |
| Planner/Merge | 1 | 2Gi | 5Gi/10Gi |
| `/dev/shm` | - | 2Gi (memory) | - |

---

## Development

### Planner CLI

```bash
# Build
cd planner && npm run build

# Run planner
node dist/index.js \
  --list tests.json \
  --durations durations.json \
  --target-minutes 60 \
  --workers 1 \
  --efficiency 0.8 \
  --max-shards 40 \
  --mode test \
  --out shards.json
```

### Durations Updater

```bash
node dist/durations-updater.js \
  --input merged-report.json \
  --durations durations.json \
  --out durations.json
```

### Run Tests Locally

```bash
# With CI settings
WORKERS=1 REPORTER=blob npx playwright test

# With HTML report
npx playwright test --reporter=html
```

---

## Cost Estimation

| Component | Monthly Cost (Est.) |
|-----------|---------------------|
| EKS Control Plane | ~$73 |
| NAT Gateway (1 AZ) | ~$45 |
| System nodes (2× t3.medium) | ~$60 |
| CI nodes (spot, during runs) | Variable |
| EBS volumes | ~$10 |
| S3 storage | ~$5 |
| **Baseline (idle)** | **~$193/mo** |

> **Note**: The $100 budget alert will fire on baseline costs. Adjust `monthly_cost_ceiling` in terraform or optimize system nodes.

---

## File Structure

```
.
├── terraform/                 # Infrastructure as Code
│   ├── backend/              # S3 state + DynamoDB lock
│   ├── network/              # VPC, subnets, NAT, S3 gateway
│   ├── ecr/                  # Container registry
│   ├── eks/                  # EKS cluster, system NG, add-ons
│   ├── karpenter/            # Karpenter controller, NodePool ci
│   ├── jenkins/              # Helm + JCasC
│   ├── s3-iam/               # Artifacts bucket, IRSA role
│   ├── budget/               # AWS Budget alert
│   ├── main.tf               # Root module
│   └── variables.tf          # All variables
├── planner/                   # TypeScript planner
│   ├── src/
│   │   ├── index.ts          # CLI entry point
│   │   ├── parser.ts         # Playwright list parser
│   │   ├── durations.ts      # durations.json load/save/EMA
│   │   ├── packer.ts         # LPT bin packing
│   │   └── durations-updater.ts  # LEARN stage updater
│   ├── tests/                # Unit tests (vitest)
│   └── package.json
├── pod-templates/            # Kubernetes pod YAML templates
│   ├── shard.yaml           # Shard pod (2 CPU, 10 Gi)
│   └── planner.yaml         # Planner/merge pod (1 CPU, 2 Gi)
├── scripts/
│   └── phase0-baseline.sh   # Baseline measurement script
├── Dockerfile               # Test image (Playwright + ffmpeg)
├── Jenkinsfile              # Pipeline definition
├── playwright.config.ts     # Playwright CI config
├── RUNBOOK.md               # Operations guide
└── README.md                # This file
```

---

## Acceptance Criteria

- ✅ Full suite ≤ 60 minutes wall time (p90 over 5 runs)
- ✅ Slowest shard within 1.3x of average
- ✅ Zero storage evictions over 10 consecutive runs
- ✅ CI nodes gone within 10 minutes after run
- ✅ One merged HTML report in S3, linked from Jenkins build
- ✅ `durations.json` updated after each successful full run
- ✅ Cost per run < current approach at equal coverage
- ✅ No static AWS credentials anywhere

---

## License

MIT