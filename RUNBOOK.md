# Runbook: Time-Aware Parallel Playwright Pipeline on Jenkins + EKS

## Overview

This runbook covers operations for the Playwright CI pipeline running on Jenkins (EKS) with Karpenter autoscaling.

**Target**: 60-minute wall time for ~800 tests
**Architecture**: PLAN → RUN (parallel shards) → MERGE → LEARN

---

## Quick Reference

| Component | Details |
|-----------|---------|
| EKS Cluster | `pw-ci-cluster` |
| Jenkins URL | `kubectl port-forward -n jenkins svc/jenkins 8080:8080` |
| Artifacts Bucket | `pw-ci-artifacts-<unique>` |
| Durations Key | `s3://<bucket>/durations/pw-ci/durations.json` |
| Karpenter NodePool | `ci` (spot + on-demand) |
| Max Shards | 40 (configurable) |

---

## Common Operations

### Access Jenkins

```bash
kubectl port-forward -n jenkins svc/jenkins 8080:8080
# Open http://localhost:8080
# User: admin, Password: <from secret>
```

### Check Cluster Status

```bash
# Nodes
kubectl get nodes -L node-type,workload,karperter.sh/capacity-type

# Karpenter
kubectl get pods -n karpenter
kubectl get nodepool,ec2nodeclass

# Jenkins pods
kubectl get pods -n jenkins
kubectl get pods -n jenkins-agents
```

### Trigger a Pipeline Run

1. Open Jenkins UI
2. Navigate to the pipeline job
3. Click "Build with Parameters"
4. Adjust parameters if needed:
   - `TARGET_MINUTES`: 60 (default)
   - `MAX_SHARDS`: 40 (default)
   - `MODE`: `test` or `file`
   - `PW_ARGS`: Additional Playwright args
   - `BASELINE`: false (default)
5. Click "Build"

### Monitor a Running Build

```bash
# Watch pod creation
kubectl get pods -n jenkins-agents -w

# Check shard logs
kubectl logs -n jenkins-agents -l app=pw-shard -f

# Check planner/merge logs
kubectl logs -n jenkins-agents -l app=pw-planner -f
```

### View Test Report

Reports are served from S3 via pre-signed URLs. The URL is posted in the Jenkins build description.

```bash
# Direct S3 access (if permissions allow)
aws s3 ls s3://<bucket>/reports/pw-ci/<job>/<build>/
```

---

## Troubleshooting

### Pods Stuck in Pending

**Symptoms**: Shard pods remain in `Pending` state

**Causes & Fixes**:

1. **No Karpenter nodes launching**
   ```bash
   kubectl logs -n karpenter -l app.kubernetes.io/name=karpenter
   # Check for: capacity errors, quota limits, spot availability
   ```

2. **ResourceQuota exceeded**
   ```bash
   kubectl get resourcequota -n jenkins-agents
   kubectl describe resourcequota jenkins-agents-quota -n jenkins-agents
   ```

3. **Node selector/taint mismatch**
   ```bash
   kubectl get nodes --show-labels | grep workload
   # Verify nodes have label: workload=ci and taint: ci=true:NoSchedule
   ```

4. **Pod template instance cap reached**
   - Check Jenkins Kubernetes plugin configuration: `containerCap` and per-template `instanceCap`
   - Should be >= MAX_SHARDS (40)

### Shard Skew Too High (>1.3x)

**Symptoms**: Some shards take much longer than others

**Fixes**:

1. Check `durations.json` freshness - stale data causes poor packing
   ```bash
   aws s3 cp s3://<bucket>/durations/pw-ci/durations.json - | jq '.updatedAt'
   ```

2. Increase `efficiency` factor (currently 0.8) to add more headroom

3. Switch to `MODE=file` if tests within files are dependent

4. Split the longest test/file (must be < target time)

### Storage Evictions (ephemeral-storage)

**Symptoms**: Pods evicted with `Evicted` reason, `ephemeral-storage` pressure

**Fixes**:

1. Increase ephemeral-storage limits in pod template (currently 20Gi limit)
2. Check ffmpeg temp file cleanup in `afterEach` hooks
3. Reduce `video`/`trace`/`screenshot` retention in `playwright.config.ts`

### Spot Interruptions

**Symptoms**: Shards fail mid-run, nodes disappear

**Behavior**: Jenkins retries the shard once (pod-level retry)

**Fixes**:

1. Verify Karpenter spot interruption handling:
   ```bash
   kubectl logs -n karpenter -l app.kubernetes.io/name=karpenter | grep -i spot
   ```

2. Check SQS queue for interruption events:
   ```bash
   aws sqs receive-message --queue-url <spot-interruption-queue>
   ```

3. Increase on-demand fallback in NodePool if spot is unreliable

### Jenkins Controller Overloaded

**Symptoms**: Slow UI, build queue delays, OOM kills

**Fixes**:

1. Increase controller heap: `-Xms2g -Xmx4g` (in Helm values)
2. Reduce `containerCap` and `maxRequestsPerHost`
3. Move heavy steps (image build) to agent pods
4. Check `jenkins-agents` ResourceQuota

### Durations.json Not Updating

**Symptoms**: `unknownTests` percentage stays high, skew doesn't improve

**Fixes**:

1. Verify LEARN stage runs and uploads:
   ```bash
   aws s3 cp s3://<bucket>/durations/pw-ci/durations.json - | jq '.updatedAt'
   ```

2. Check merged JSON report format matches extractor expectations

3. Run planner locally with `--list` and `--durations` to debug

---

## Scaling Operations

### Increase Max Shards

1. Update `MAX_SHARDS` parameter in pipeline (or Jenkins job config)
2. Update Karpenter NodePool CPU limit:
   ```bash
   kubectl patch nodepool ci --type merge -p '{"spec":{"limits":{"cpu":"<new_limit>"}}}'
   # New limit ≈ MAX_SHARDS * 2 + 4
   ```
3. Update Jenkins Kubernetes plugin `containerCap` and pod template `instanceCap`

### Change Instance Types

Edit `terraform/karpenter/main.tf` NodePool requirements:
```hcl
requirements = [
  { key = "karpenter.k8s.aws/instance-size", operator = "In", values = ["large", "xlarge", "2xlarge", "4xlarge"] }
]
```
Then `terraform apply -target=module.karpenter`

### Adjust Spot/On-Demand Mix

Edit NodePool capacity types in Terraform or Karpenter CR:
```hcl
# Spot preferred, on-demand fallback
values = ["spot", "on-demand"]
```

---

## Cost Management

### View Current Costs

```bash
# AWS Cost Explorer (CLI)
aws ce get-cost-and-usage \
  --time-period Start=$(date -d 'first day of this month' +%Y-%m-%d),End=$(date +%Y-%m-%d) \
  --granularity DAILY \
  --metrics BlendedCost \
  --group-by Type=DIMENSION,Key=SERVICE
```

### Budget Alert

Budget alert configured at $100/month (80% actual, 100% forecast). Check alerts:
```bash
aws budgets describe-budgets --account-id <account-id>
```

### Tear Down (Destroy Order)

```bash
# 1. Stop all Jenkins builds
# 2. Delete Jenkins resources
terraform destroy -target=module.jenkins

# 3. Delete Karpenter (terminates nodes)
terraform destroy -target=module.karpenter

# 4. Delete EKS
terraform destroy -target=module.eks

# 5. Delete ECR
terraform destroy -target=module.ecr

# 6. Delete Network
terraform destroy -target=module.network

# 7. Delete Backend (last - destroys state bucket)
terraform destroy -target=module.backend
```

---

## Emergency Procedures

### Full Pipeline Hang

1. Cancel Jenkins build
2. Delete all jenkins-agents pods:
   ```bash
   kubectl delete pods -n jenkins-agents --all
   ```
3. Wait for Karpenter to scale nodes to zero
4. Check Jenkins controller logs

### Cluster Unreachable

1. Check EKS control plane health in AWS Console
2. Verify VPC endpoints (S3 gateway) are working
3. Check security groups for control plane access

### Stuck Karpenter Nodes

```bash
# Force delete node (last resort)
kubectl delete node <node-name> --grace-period=0 --force
# Karpenter will recreate if pods still pending
```

---

## Key Metrics to Monitor

| Metric | Target | Alert Threshold |
|--------|--------|-----------------|
| Wall time (p90) | ≤ 60 min | > 70 min |
| Shard skew ratio | ≤ 1.3 | > 1.3 |
| Storage evictions | 0 | > 0 |
| Unknown test % | < 5% | > 5% |
| Spot interruption rate | < 10% | > 20% |
| Monthly cost | < $100 | > $80 |

---

## Contacts

- **Platform Team**: For EKS/Karpenter/Jenkins infrastructure issues
- **QA Team**: For test flakiness, duration data quality
- **AWS Support**: For spot capacity, billing issues

---

## Version History

| Date | Version | Changes |
|------|---------|---------|
| 2026-12-12 | 1.0 | Initial runbook |