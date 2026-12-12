# Time-Aware Parallel Playwright Pipeline on Jenkins + EKS

> **Goal**: Reduce a 16-hour Playwright test suite to ~60 minutes wall time using duration-based LPT bin packing across dynamically scaled Karpenter nodes.

---

## 🏗️ Architecture Overview

### High-Level Pipeline Flow

```mermaid
flowchart LR
    subgraph Pipeline["CI Pipeline Stages"]
        direction LR
        PLAN["PLAN\n1 Pod (Planner)\n• List tests (--list)\n• Load durations.json\n• LPT bin packing\n• Write shards.json"]
        RUN["RUN\nN Parallel Pods (2 CPU / 10 Gi)\n• Each runs assigned tests\n• --reporter=blob\n• Upload blob-report/ → S3\n• Upload failure artifacts → S3"]
        MERGE["MERGE\n1 Pod (Planner)\n• Download all blobs\n• playwright merge-reports\n• Upload HTML + JSON → S3\n• Generate presigned URL"]
        LEARN["LEARN\nSame pod as MERGE\n• Extract per-test durations\n• EMA update durations.json\n• Write to S3 (versioned)"]
    end

    subgraph Storage["S3 Artifact Store (IRSA)"]
        BLOBS["blobs/<run>/shard-*/\n3-day retention"]
        REPORTS["reports/<run>/\n30-90 day retention\nHTML + JSON"]
        DURATIONS["durations/<project>/durations.json\n365-day retention\nVersioned"]
        ARTIFACTS["artifacts/<run>/shard-*/\nFailure videos, traces, screenshots"]
    end

    subgraph Autoscaling["Karpenter Autoscaling"]
        NODEPOOL["NodePool: ci\n• Labels: workload=ci\n• Taint: ci=true:NoSchedule\n• Spot preferred + on-demand fallback\n• Instance: 8-16 vCPU\n• Root: 100-200 GiB gp3\n• Scale-to-zero after run\n• CPU limit: MAX_SHARDS × 2"]
    end

    PLAN --> RUN
    RUN --> MERGE
    MERGE --> LEARN
    RUN -.->|upload blobs| BLOBS
    RUN -.->|upload artifacts| ARTIFACTS
    MERGE -.->|download blobs| BLOBS
    MERGE -.->|upload report| REPORTS
    LEARN -.->|read/write| DURATIONS
    RUN -.->|triggers| NODEPOOL
    NODEPOOL -.->|provides nodes| RUN

    classDef stage fill:#161b22,stroke:#30363d,stroke-width:1.5,color:#e6edf3
    classDef storage fill:#161b22,stroke:#d29922,stroke-width:1.5,color:#e6edf3
    classDef auto fill:#161b22,stroke:#a371f7,stroke-width:1.5,color:#e6edf3

    class PLAN,RUN,MERGE,LEARN stage
    class BLOBS,REPORTS,DURATIONS,ARTIFACTS storage
    class NODEPOOL auto
```

---

### Infrastructure Architecture (AWS EKS)

```mermaid
flowchart TB
    subgraph AWS["AWS Account / Region"]
        subgraph VPC["VPC (3 AZs) - Network Module"]
            direction TB
            subgraph AZA["AZ-A"]
                PRIV_A["Private Subnet\n(CI nodes)"]
                PUB_A["Public Subnet\n(ALB/NAT)"]
            end
            subgraph AZB["AZ-B"]
                PRIV_B["Private Subnet\n(CI nodes)"]
                PUB_B["Public Subnet\n(ALB/NAT)"]
            end
            subgraph AZC["AZ-C"]
                PRIV_C["Private Subnet\n(CI nodes)"]
                PUB_C["Public Subnet\n(ALB/NAT)"]
            end
            S3GW["S3 Gateway Endpoint\n(free, off NAT)"]
        end

        subgraph EKS["EKS Cluster Module"]
            CP["Control Plane\n• OIDC Provider for IRSA\n• Private endpoint"]
            SYS_NG["Managed Node Group: system\n2× t3.medium (on-demand)\n• CoreDNS, Karpenter\n• Jenkins Controller\n• EBS CSI Driver"]
            ADDONS["Add-ons\nVPC CNI • CoreDNS • kube-proxy\nEBS CSI Driver"]
            ECR["ECR Repository\npw-tests image\nLifecycle: keep last N tags"]
        end

        subgraph Autoscaling["Karpenter (on system nodes)"]
            KP_CTRL["Karpenter Controller"]
            NODEPOOL["NodePool: ci\n• Labels: workload=ci\n• Taint: ci=true:NoSchedule\n• Capacity: spot + on-demand fallback\n• Instance types: 8-16 vCPU\n• Root volume: 100-200 GiB gp3\n• Consolidation + scale-to-zero\n• CPU limit: MAX_SHARDS × 2"]
        end

        subgraph Jenkins_["Jenkins (Helm + JCasC)"]
            JENKINS_CTRL["Controller (on system nodes)\n• PVC: EBS gp3 for JENKINS_HOME\n• K8s Plugin preconfigured"]
            POD_TEMPLATES["Pod Templates\n• pw-shard (2 CPU, 10 Gi)\n• pw-planner (1 CPU, 2 Gi)"]
            AGENT_NS["Agent Namespace: jenkins-agents\n• ResourceQuota"]
        end

        subgraph S3_IAM["S3 + IAM (IRSA)"]
            BUCKET["Artifacts Bucket\n• Versioning enabled\n• SSE encryption\n• Block public access"]
            LIFECYCLE["Lifecycle Rules\n• blobs: 3 days\n• reports: 30-90 days\n• durations: 365 days"]
            IRSA["IRSA Role: pw-ci\n• Scoped to run prefixes\n• s3:PutObject, GetObject, ListBucket\n• No static credentials"]
        end

        BUDGET["AWS Budgets Alert\nMonthly cost ceiling"]
    end

    %% Connections
    PRIV_A -.->|Karpenter launches| NODEPOOL
    PRIV_B -.->|Karpenter launches| NODEPOOL
    PRIV_C -.->|Karpenter launches| NODEPOOL
    NODEPOOL -.->|CI pods run on| PRIV_A
    NODEPOOL -.->|CI pods run on| PRIV_B
    NODEPOOL -.->|CI pods run on| PRIV_C

    SYS_NG -.->|hosts| KP_CTRL
    SYS_NG -.->|hosts| JENKINS_CTRL
    KP_CTRL --> NODEPOOL

    JENKINS_CTRL --> POD_TEMPLATES
    POD_TEMPLATES -.->|shard pods| NODEPOOL
    POD_TEMPLATES -.->|planner pods| SYS_NG

    BUCKET --> LIFECYCLE
    IRSA -.->|assumed by| POD_TEMPLATES
    IRSA --> BUCKET

    S3GW -.->|S3 traffic| BUCKET

    classDef vpc fill:#0d1117,stroke:#238636,stroke-width:1.5,color:#e6edf3
    classDef eks fill:#161b22,stroke:#58a6ff,stroke-width:1.5,color:#e6edf3
    classDef karp fill:#161b22,stroke:#a371f7,stroke-width:1.5,color:#e6edf3
    classDef jen fill:#161b22,stroke:#58a6ff,stroke-width:1.5,color:#e6edf3
    classDef s3 fill:#161b22,stroke:#d29922,stroke-width:1.5,color:#e6edf3
    classDef bud fill:#161b22,stroke:#f85149,stroke-width:1.5,color:#e6edf3

    class PRIV_A,PRIV_B,PRIV_C,PUB_A,PUB_B,PUB_C,S3GW vpc
    class CP,SYS_NG,ADDONS,ECR eks
    class KP_CTRL,NODEPOOL karp
    class JENKINS_CTRL,POD_TEMPLATES,AGENT_NS jen
    class BUCKET,LIFECYCLE,IRSA s3
    class BUDGET bud
```

---

## 🧩 Components

| Component | Technology | Purpose |
|-----------|------------|---------|
| **Infrastructure** | Terraform + Helm | EKS, Karpenter, Jenkins, ECR, S3, IAM |
| **Planner** | TypeScript (Node.js) | LPT bin packing, CLI `pw-planner` |
| **Pipeline** | Jenkinsfile (scripted) | Plan → parallel Run → Merge → Learn |
| **Test Runner** | Playwright (TypeScript) | Chromium, blob reporter, failure artifacts |
| **Autoscaling** | Karpenter | Spot-preferred NodePool `ci`, scale-to-zero |
| **Artifacts** | S3 + IRSA | Blobs (3d), HTML reports (30-90d), durations (365d) |

---

## ⚡ Quick Start

### Prerequisites

- AWS account with permissions for EKS, EC2, ECR, S3, IAM, Budgets
- Terraform ≥ 1.6, `kubectl`, `helm`, `docker`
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

### 2. Deploy Infrastructure (Phased — Review Each Plan!)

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

## ⚙️ Configuration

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

## 🛠️ Development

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

## 💰 Cost Estimation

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

## 📁 File Structure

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

## ✅ Acceptance Criteria

- ✅ Full suite ≤ 60 minutes wall time (p90 over 5 runs)
- ✅ Slowest shard within 1.3x of average
- ✅ Zero storage evictions over 10 consecutive runs
- ✅ CI nodes gone within 10 minutes after run
- ✅ One merged HTML report in S3, linked from Jenkins build
- ✅ `durations.json` updated after each successful full run
- ✅ Cost per run < current approach at equal coverage
- ✅ No static AWS credentials anywhere

---

## 📚 Related Documentation

- [RUNBOOK.md](RUNBOOK.md) — Operations guide, troubleshooting, run procedures
- [SPEC.md](SPEC.md) — Detailed specification, algorithm, and implementation notes
- [planner/README.md](planner/README.md) — Planner-specific documentation

---

## 📄 License

MIT