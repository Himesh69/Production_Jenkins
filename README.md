# Time-Aware Parallel Playwright Pipeline on Jenkins + EKS

> **Goal**: Reduce a 16-hour Playwright test suite to ~60 minutes wall time using duration-based LPT bin packing across dynamically scaled Karpenter nodes.

---

## 🏗️ Architecture Overview

### High-Level Pipeline Flow

<div align="center">
<svg width="100%" max-width="900" viewBox="0 0 900 520" xmlns="http://www.w3.org/2000/svg" style="background: #0d1117; border-radius: 8px; padding: 20px;">
  <!-- Title -->
  <text x="450" y="35" text-anchor="middle" font-family="system-ui, sans-serif" font-size="18" font-weight="600" fill="#e6edf3">CI Pipeline: PLAN → RUN (Parallel) → MERGE → LEARN</text>

  <!-- Pipeline Stages -->
  <g font-family="system-ui, sans-serif">
    <!-- PLAN Stage -->
    <rect x="40" y="60" width="180" height="120" rx="8" fill="#161b22" stroke="#30363d" stroke-width="1.5"/>
    <text x="130" y="90" text-anchor="middle" font-size="14" font-weight="600" fill="#58a6ff">PLAN</text>
    <text x="130" y="115" text-anchor="middle" font-size="11" fill="#8b949e">1 Pod (Planner)</text>
    <text x="130" y="138" text-anchor="middle" font-size="10" fill="#8b949e">• List tests (--list)</text>
    <text x="130" y="153" text-anchor="middle" font-size="10" fill="#8b949e">• Load durations.json</text>
    <text x="130" y="168" text-anchor="middle" font-size="10" fill="#8b949e">• LPT bin packing</text>
    <text x="130" y="183" text-anchor="middle" font-size="10" fill="#8b949e">• Write shards.json</text>

    <!-- Arrow PLAN → RUN -->
    <path d="M220 120 L280 120" stroke="#58a6ff" stroke-width="2" marker-end="url(#arrow)"/>

    <!-- RUN Stage (Parallel Shards) -->
    <rect x="280" y="40" width="340" height="160" rx="8" fill="#161b22" stroke="#30363d" stroke-width="1.5"/>
    <text x="450" y="70" text-anchor="middle" font-size="14" font-weight="600" fill="#58a6ff">RUN</text>
    <text x="450" y="92" text-anchor="middle" font-size="11" fill="#8b949e">N Parallel Pods (2 CPU / 10 Gi)</text>

    <!-- Shard pods visual -->
    <g transform="translate(310, 110)">
      <rect x="0" y="0" width="90" height="55" rx="4" fill="#0d1117" stroke="#238636" stroke-width="1"/>
      <text x="45" y="22" text-anchor="middle" font-size="10" font-weight="600" fill="#3fb950">Shard 1</text>
      <text x="45" y="40" text-anchor="middle" font-size="9" fill="#8b949e">blob-report/ → S3</text>
    </g>
    <g transform="translate(420, 110)">
      <rect x="0" y="0" width="90" height="55" rx="4" fill="#0d1117" stroke="#238636" stroke-width="1"/>
      <text x="45" y="22" text-anchor="middle" font-size="10" font-weight="600" fill="#3fb950">Shard 2</text>
      <text x="45" y="40" text-anchor="middle" font-size="9" fill="#8b949e">blob-report/ → S3</text>
    </g>
    <g transform="translate(530, 110)">
      <rect x="0" y="0" width="90" height="55" rx="4" fill="#0d1117" stroke="#238636" stroke-width="1"/>
      <text x="45" y="22" text-anchor="middle" font-size="10" font-weight="600" fill="#3fb950">Shard N</text>
      <text x="45" y="40" text-anchor="middle" font-size="9" fill="#8b949e">blob-report/ → S3</text>
    </g>

    <!-- Arrow RUN → MERGE -->
    <path d="M620 120 L680 120" stroke="#58a6ff" stroke-width="2" marker-end="url(#arrow)"/>

    <!-- MERGE Stage -->
    <rect x="680" y="60" width="180" height="120" rx="8" fill="#161b22" stroke="#30363d" stroke-width="1.5"/>
    <text x="770" y="90" text-anchor="middle" font-size="14" font-weight="600" fill="#58a6ff">MERGE</text>
    <text x="770" y="115" text-anchor="middle" font-size="11" fill="#8b949e">1 Pod (Planner)</text>
    <text x="770" y="138" text-anchor="middle" font-size="10" fill="#8b949e">• Download blobs</text>
    <text x="770" y="153" text-anchor="middle" font-size="10" fill="#8b949e">• playwright merge-reports</text>
    <text x="770" y="168" text-anchor="middle" font-size="10" fill="#8b949e">• Upload HTML + JSON</text>
    <text x="770" y="183" text-anchor="middle" font-size="10" fill="#8b949e">• S3 + Presigned URL</text>

    <!-- Arrow MERGE → LEARN -->
    <path d="M130 190 L130 250" stroke="#58a6ff" stroke-width="2" marker-end="url(#arrow)"/>

    <!-- LEARN Stage -->
    <rect x="40" y="250" width="180" height="100" rx="8" fill="#161b22" stroke="#30363d" stroke-width="1.5"/>
    <text x="130" y="275" text-anchor="middle" font-size="14" font-weight="600" fill="#58a6ff">LEARN</text>
    <text x="130" y="295" text-anchor="middle" font-size="11" fill="#8b949e">Same pod as MERGE</text>
    <text x="130" y="315" text-anchor="middle" font-size="10" fill="#8b949e">• Per-test durations</text>
    <text x="130" y="330" text-anchor="middle" font-size="10" fill="#8b949e">• EMA update</text>
    <text x="130" y="345" text-anchor="middle" font-size="10" fill="#8b949e">• Write durations.json</text>

    <!-- S3 Artifact Store -->
    <rect x="300" y="230" width="300" height="140" rx="8" fill="#161b22" stroke="#d29922" stroke-width="1.5"/>
    <text x="450" y="255" text-anchor="middle" font-size="14" font-weight="600" fill="#d29922">S3 Artifact Store (IRSA)</text>
    <text x="450" y="280" text-anchor="middle" font-size="10" fill="#8b949e">• blobs/&lt;run&gt;/shard-*/ (3d retention)</text>
    <text x="450" y="295" text-anchor="middle" font-size="10" fill="#8b949e">• reports/&lt;run&gt;/ (30-90d retention)</text>
    <text x="450" y="310" text-anchor="middle" font-size="10" fill="#8b949e">• durations/&lt;project&gt;/durations.json (365d, versioned)</text>
    <text x="450" y="325" text-anchor="middle" font-size="10" fill="#8b949e">• artifacts/&lt;run&gt;/shard-*/ (failure videos, traces)</text>

    <!-- Karpenter Autoscaling -->
    <rect x="650" y="230" width="190" height="140" rx="8" fill="#161b22" stroke="#a371f7" stroke-width="1.5"/>
    <text x="745" y="255" text-anchor="middle" font-size="14" font-weight="600" fill="#a371f7">Karpenter</text>
    <text x="745" y="280" text-anchor="middle" font-size="10" fill="#8b949e">• NodePool: ci (spot preferred)</text>
    <text x="745" y="295" text-anchor="middle" font-size="10" fill="#8b949e">• Taint: ci=true:NoSchedule</text>
    <text x="745" y="310" text-anchor="middle" font-size="10" fill="#8b949e">• Scale-to-zero after run</text>
    <text x="745" y="325" text-anchor="middle" font-size="10" fill="#8b949e">• CPU limit: MAX_SHARDS × 2</text>

    <!-- Jenkins Controller -->
    <rect x="40" y="370" width="820" height="80" rx="8" fill="#161b22" stroke="#30363d" stroke-width="1.5"/>
    <text x="450" y="395" text-anchor="middle" font-size="14" font-weight="600" fill="#e6edf3">Jenkins Controller (Stable, System Node Group)</text>
    <text x="450" y="418" text-anchor="middle" font-size="10" fill="#8b949e">• JCasC Configuration • Kubernetes Plugin • Pod Templates • Credentials/IRSA • Build Orchestration</text>

    <!-- Arrow definitions -->
    <defs>
      <marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto" markerUnits="strokeWidth">
        <path d="M0,0 L0,6 L9,3 z" fill="#58a6ff"/>
      </marker>
    </defs>
  </g>
</svg>
</div>

---

### Infrastructure Architecture (AWS EKS)

<div align="center">
<svg width="100%" max-width="1000" viewBox="0 0 1000 600" xmlns="http://www.w3.org/2000/svg" style="background: #0d1117; border-radius: 8px; padding: 20px;">
  <text x="500" y="35" text-anchor="middle" font-family="system-ui, sans-serif" font-size="18" font-weight="600" fill="#e6edf3">AWS EKS Infrastructure — Terraform Modules</text>

  <!-- VPC Network Layer -->
  <rect x="20" y="60" width="960" height="160" rx="8" fill="#161b22" stroke="#30363d" stroke-width="1.5"/>
  <text x="500" y="85" text-anchor="middle" font-family="system-ui, sans-serif" font-size="14" font-weight="600" fill="#58a6ff">Network Module (VPC, 3 AZs)</text>

  <!-- AZs -->
  <g font-family="system-ui, sans-serif" font-size="10">
    <rect x="40" y="100" width="300" height="100" rx="4" fill="#0d1117" stroke="#238636" stroke-width="1"/>
    <text x="190" y="118" text-anchor="middle" font-weight="600" fill="#3fb950">AZ-A</text>
    <text x="190" y="135" text-anchor="middle" fill="#8b949e">Private Subnet (CI nodes)</text>
    <text x="190" y="150" text-anchor="middle" fill="#8b949e">Public Subnet (ALB/NAT)</text>

    <rect x="350" y="100" width="300" height="100" rx="4" fill="#0d1117" stroke="#238636" stroke-width="1"/>
    <text x="500" y="118" text-anchor="middle" font-weight="600" fill="#3fb950">AZ-B</text>
    <text x="500" y="135" text-anchor="middle" fill="#8b949e">Private Subnet (CI nodes)</text>
    <text x="500" y="150" text-anchor="middle" fill="#8b949e">Public Subnet (ALB/NAT)</text>

    <rect x="660" y="100" width="300" height="100" rx="4" fill="#0d1117" stroke="#238636" stroke-width="1"/>
    <text x="810" y="118" text-anchor="middle" font-weight="600" fill="#3fb950">AZ-C</text>
    <text x="810" y="135" text-anchor="middle" fill="#8b949e">Private Subnet (CI nodes)</text>
    <text x="810" y="150" text-anchor="middle" fill="#8b949e">Public Subnet (ALB/NAT)</text>
  </g>

  <!-- S3 Gateway Endpoint -->
  <rect x="40" y="210" width="920" height="30" rx="4" fill="#0d1117" stroke="#d29922" stroke-width="1" stroke-dasharray="4,2"/>
  <text x="500" y="230" text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" fill="#d29922">S3 Gateway Endpoint (free, keeps S3 traffic off NAT)</text>

  <!-- EKS Cluster -->
  <rect x="20" y="250" width="470" height="320" rx="8" fill="#161b22" stroke="#30363d" stroke-width="1.5"/>
  <text x="255" y="275" text-anchor="middle" font-family="system-ui, sans-serif" font-size="14" font-weight="600" fill="#58a6ff">EKS Cluster Module</text>

  <g font-family="system-ui, sans-serif" font-size="10" fill="#8b949e">
    <rect x="40" y="295" width="430" height="50" rx="4" fill="#0d1117" stroke="#30363d"/>
    <text x="60" y="320" font-weight="600" fill="#e6edf3">Control Plane</text>
    <text x="255" y="338" text-anchor="middle">OIDC Provider for IRSA • Private endpoint</text>

    <rect x="40" y="360" width="430" height="50" rx="4" fill="#0d1117" stroke="#30363d"/>
    <text x="60" y="385" font-weight="600" fill="#e6edf3">Managed Node Group: system (2× t3.medium)</text>
    <text x="255" y="403" text-anchor="middle">CoreDNS, Karpenter, Jenkins Controller, EBS CSI</text>

    <rect x="40" y="425" width="430" height="50" rx="4" fill="#0d1117" stroke="#30363d"/>
    <text x="60" y="450" font-weight="600" fill="#e6edf3">Add-ons</text>
    <text x="255" y="468" text-anchor="middle">VPC CNI • CoreDNS • kube-proxy • EBS CSI Driver</text>

    <rect x="40" y="490" width="430" height="50" rx="4" fill="#0d1117" stroke="#30363d"/>
    <text x="60" y="515" font-weight="600" fill="#e6edf3">ECR Repository</text>
    <text x="255" y="533" text-anchor="middle">pw-tests image • Lifecycle: keep last N tags</text>
  </g>

  <!-- Karpenter + Jenkins -->
  <rect x="510" y="250" width="470" height="320" rx="8" fill="#161b22" stroke="#30363d" stroke-width="1.5"/>
  <text x="745" y="275" text-anchor="middle" font-family="system-ui, sans-serif" font-size="14" font-weight="600" fill="#a371f7">Autoscaling & CI Runtime</text>

  <g font-family="system-ui, sans-serif" font-size="10" fill="#8b949e">
    <rect x="530" y="295" width="430" height="70" rx="4" fill="#0d1117" stroke="#a371f7" stroke-width="1"/>
    <text x="550" y="318" font-weight="600" fill="#a371f7">Karpenter Controller (on system nodes)</text>
    <text x="745" y="340" text-anchor="middle">NodePool: ci • Labels: workload=ci • Taint: ci=true:NoSchedule</text>
    <text x="745" y="355" text-anchor="middle">Capacity: spot + on-demand fallback • Instance: 8-16 vCPU • Root: 100-200 GiB gp3</text>

    <rect x="530" y="380" width="430" height="70" rx="4" fill="#0d1117" stroke="#58a6ff" stroke-width="1"/>
    <text x="550" y="403" font-weight="600" fill="#58a6ff">Jenkins (Helm + JCasC)</text>
    <text x="745" y="425" text-anchor="middle">Namespace: jenkins • Controller on system nodes • PVC: EBS gp3 for JENKINS_HOME</text>
    <text x="745" y="440" text-anchor="middle">Kubernetes Plugin • Pod Templates: pw-shard, pw-planner • Agent NS: jenkins-agents</text>

    <rect x="530" y="465" width="430" height="70" rx="4" fill="#0d1117" stroke="#d29922" stroke-width="1"/>
    <text x="550" y="488" font-weight="600" fill="#d29922">S3 + IAM (IRSA)</text>
    <text x="745" y="510" text-anchor="middle">Bucket: versioned • Lifecycle: blobs 3d, reports 30-90d, durations 365d</text>
    <text x="745" y="525" text-anchor="middle">Role: pw-ci • Scoped to run prefixes • No static credentials</text>

    <rect x="530" y="550" width="430" height="15" rx="4" fill="#0d1117" stroke="#f85149" stroke-width="1"/>
    <text x="745" y="560" text-anchor="middle" font-size="9" fill="#f85149">Budget Alert: AWS Budgets at monthly ceiling</text>
  </g>
</svg>
</div>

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