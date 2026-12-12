# Terraform Infrastructure for Playwright CI on EKS

This directory contains the Terraform configuration to provision the complete infrastructure for the Time-Aware Parallel Playwright Pipeline on Jenkins + EKS.

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                         AWS Account                              │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────┐  │
│  │   Network    │  │     EKS      │  │      Karpenter       │  │
│  │  (VPC, NAT,  │  │  (Control    │  │  (NodePool ci,       │  │
│  │   S3 GW)     │  │   Plane,     │  │   EC2NodeClass,      │  │
│  └──────────────┘  │  System NG)  │  │   Spot Queue)        │  │
│                    └──────────────┘  └──────────────────────┘  │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────┐  │
│  │     ECR      │  │   Jenkins    │  │      S3 + IAM        │  │
│  │ (Test Image) │  │ (Controller, │  │ (Artifacts, Reports, │  │
│  └──────────────┘  │  JCasC)      │  │  IRSA pw-ci)         │  │
│                    └──────────────┘  └──────────────────────┘  │
│  ┌──────────────┐                                               │
│  │    Budget    │                                               │
│  │  ($100/mo)   │                                               │
│  └──────────────┘                                               │
└─────────────────────────────────────────────────────────────────┘
```

## Modules

| Module | Purpose | Order |
|--------|---------|-------|
| `backend` | S3 bucket + DynamoDB for Terraform state | 1 |
| `network` | VPC, subnets, NAT gateway, S3 gateway endpoint | 2 |
| `ecr` | Container registry for Playwright test image | 3 |
| `eks` | EKS cluster, system node group, core add-ons | 4 |
| `karpenter` | Karpenter controller, NodePool `ci`, spot interruption handling | 5 |
| `jenkins` | Jenkins controller (Helm + JCasC), agent namespace, ResourceQuota | 6 |
| `s3-iam` | Artifacts bucket with lifecycle, IRSA role `pw-ci` for pods | 7 |
| `budget` | AWS Budget alert at $100/month | 8 |

## Prerequisites

- Terraform >= 1.6
- AWS CLI configured with credentials
- `kubectl`, `helm` for post-deploy verification

## Quick Start

### 1. Configure Variables

Copy the example and edit required values:

```bash
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars with your values
```

**Required changes:**
- `aws_account_id` - Your AWS account ID
- `tfstate_bucket_name` - Globally unique S3 bucket name
- `artifacts_bucket_name` - Globally unique S3 bucket name
- `jenkins_admin_password` - Strong password
- `alert_email` - Email for budget alerts

### 2. Initialize Backend (First Time Only)

```bash
cd terraform/backend
terraform init
terraform plan
terraform apply  # Creates state bucket + lock table
```

### 3. Initialize Root Module

```bash
cd ../..
terraform init \
  -backend-config="bucket=pw-ci-tfstate-YOUR_UNIQUE_NAME" \
  -backend-config="key=pw-ci/terraform.tfstate" \
  -backend-config="region=us-east-1" \
  -backend-config="dynamodb_table=pw-ci-tfstate-lock" \
  -backend-config="encrypt=true"
```

### 4. Plan and Apply Each Layer

```bash
# Network
terraform plan -target=module.network
terraform apply -target=module.network

# ECR
terraform plan -target=module.ecr
terraform apply -target=module.ecr

# EKS (takes ~15 min)
terraform plan -target=module.eks
terraform apply -target=module.eks

# Karpenter
terraform plan -target=module.karpenter
terraform apply -target=module.karpenter

# Jenkins
terraform plan -target=module.jenkins
terraform apply -target=module.jenkins

# S3 + IAM
terraform plan -target=module.s3_iam
terraform apply -target=module.s3_iam

# Budget
terraform plan -target=module.budget
terraform apply -target=module.budget
```

### 5. Verify

```bash
# Update kubeconfig
aws eks update-kubeconfig --name pw-ci-cluster --region us-east-1

# Check nodes
kubectl get nodes -L node-type,workload

# Check Karpenter
kubectl get pods -n karpenter
kubectl get nodepool,ec2nodeclass

# Check Jenkins
kubectl get pods -n jenkins
kubectl port-forward -n jenkins svc/jenkins 8080:8080
# Open http://localhost:8080, login with admin / <your-password>
```

## Key Configuration Details

### Network
- VPC: `10.0.0.0/16` across 3 AZs
- Single NAT Gateway (cost optimization, single-AZ risk accepted)
- S3 Gateway Endpoint (free, keeps S3 traffic off NAT)

### EKS
- Kubernetes 1.29
- System managed node group: 2 × t3.medium (on-demand) for CoreDNS, Karpenter, Jenkins controller
- Core add-ons: VPC CNI, CoreDNS, kube-proxy, EBS CSI driver (with IRSA)

### Karpenter
- NodePool `ci`: spot + on-demand, instance sizes large/xlarge/2xlarge (8-16 vCPU)
- Labels: `workload=ci`, taint `ci=true:NoSchedule`
- Consolidation: `WhenEmptyOrUnderutilized`, 30s delay
- CPU limit: `MAX_SHARDS * 2 + 4` (default 84)
- Root volume: 100 GiB gp3
- Spot interruption handling via SQS + EventBridge

### Jenkins
- Official Helm chart with JCasC
- Controller on system nodes (t3.medium)
- Kubernetes plugin preconfigured with two pod templates:
  - `pw-shard`: 2 CPU / 8-10 Gi req, 10 Gi lim, 15-20 Gi ephemeral-storage
  - `pw-planner`: 1 CPU / 2 Gi (small)
- EBS gp3 volume for JENKINS_HOME (100 GiB)
- Agent namespace `jenkins-agents` with ResourceQuota
- Access via `kubectl port-forward` (no ALB)

### S3 + IAM
- Bucket with versioning
- Lifecycle: blobs 3 days, HTML reports 90 days, durations.json 365 days
- IRSA role `pw-ci` scoped to run prefixes only
- No static credentials

### Budget
- $100/month ceiling with 80% actual / 100% forecast alerts

## Cost Estimation (Rough)

| Component | Monthly Cost (Est.) |
|-----------|---------------------|
| EKS Control Plane | ~$73 |
| NAT Gateway | ~$45 |
| System nodes (2× t3.medium) | ~$60 |
| CI nodes (spot, during runs) | Variable |
| EBS volumes | ~$10 |
| S3 storage | ~$5 |
| **Total baseline** | **~$193/mo** |
| **During active runs** | **+ CI node costs** |

> Note: The $100 budget alert will fire on baseline costs. Adjust `monthly_cost_ceiling` or use on-demand only for system nodes if needed.

## Destroy Order

```bash
terraform destroy -target=module.jenkins
terraform destroy -target=module.karpenter
terraform destroy -target=module.eks
terraform destroy -target=module.ecr
terraform destroy -target=module.network
terraform destroy -target=module.backend
```

## Next Steps After Infrastructure

1. **Build and push test image** to ECR (see `../Dockerfile`)
2. **Create Kubernetes SA `pw-ci`** in `jenkins-agents` namespace with IRSA annotation
3. **Run Phase 0 baseline** (see SPEC.md)
4. **Develop Planner** (see `../planner/`)
5. **Create Jenkinsfile** and run pipeline

## Troubleshooting

### Karpenter nodes not launching
- Check `kubectl logs -n karpenter -l app.kubernetes.io/name=karpenter`
- Verify NodePool/EC2NodeClass exist: `kubectl get nodepool,ec2nodeclass`
- Check spot capacity in AZs

### Jenkins pods pending
- Check ResourceQuota: `kubectl get resourcequota -n jenkins-agents`
- Check node labels/taints: `kubectl get nodes --show-labels`
- Verify pod template matches node selector/tolerations

### IRSA not working
- Verify OIDC provider: `aws iam list-open-id-connect-providers`
- Check SA annotation: `kubectl get sa pw-ci -n jenkins-agents -o yaml`
- Test with `aws sts get-caller-identity` from a pod