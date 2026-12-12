#!/usr/bin/env bash
# Phase 0 Baseline Measurement Script
# Run this after infrastructure is deployed to establish baseline metrics

set -euo pipefail

# Configuration
CLUSTER_NAME="${CLUSTER_NAME:-pw-ci-cluster}"
REGION="${AWS_REGION:-us-east-1}"
NAMESPACE="jenkins-agents"
ECR_URL="${ECR_REPOSITORY_URL}"
BUILD_TAG="baseline-$(date +%s)"

echo "=== Phase 0 Baseline Measurement ==="
echo "Cluster: $CLUSTER_NAME"
echo "Region: $REGION"
echo "ECR: $ECR_URL"
echo "Build tag: $BUILD_TAG"

# 1. Verify cluster access
echo "--- Verifying cluster access ---"
aws eks update-kubeconfig --name "$CLUSTER_NAME" --region "$REGION"
kubectl get nodes -L node-type,workload

# 2. Build and push test image
echo "--- Building test image ---"
docker build -t "$ECR_URL:$BUILD_TAG" .
aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$ECR_URL"
docker push "$ECR_URL:$BUILD_TAG"

# 3. Run connectivity test
echo "--- Running connectivity test ---"
cat <<EOF | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: connectivity-test
  namespace: $NAMESPACE
  labels:
    app: pw-connectivity-test
spec:
  restartPolicy: Never
  serviceAccountName: pw-ci
  tolerations:
    - key: "ci"
      operator: "Equal"
      value: "true"
      effect: "NoSchedule"
  nodeSelector:
    workload: "ci"
  containers:
    - name: pw
      image: $ECR_URL:$BUILD_TAG
      command: ["npx", "playwright", "test", "--project=chromium", "--reporter=list", "tests/connectivity.spec.ts"]
      resources:
        requests:
          cpu: "1"
          memory: "2Gi"
        limits:
          cpu: "1"
          memory: "4Gi"
EOF

kubectl wait --for=condition=Ready pod/connectivity-test -n "$NAMESPACE" --timeout=60s
kubectl logs connectivity-test -n "$NAMESPACE"
kubectl delete pod connectivity-test -n "$NAMESPACE"

# 4. Run baseline with fixed shard count (20 shards, file mode)
echo "--- Running baseline (20 shards, file mode) ---"
cat <<EOF | kubectl apply -f -
apiVersion: batch/v1
kind: Job
metadata:
  name: baseline-run
  namespace: $NAMESPACE
spec:
  ttlSecondsAfterFinished: 3600
  template:
    spec:
      restartPolicy: Never
      serviceAccountName: pw-ci
      tolerations:
        - key: "ci"
          operator: "Equal"
          value: "true"
          effect: "NoSchedule"
      nodeSelector:
        workload: "ci"
      containers:
        - name: planner
          image: $ECR_URL:$BUILD_TAG
          command: ["bash", "-c"]
          args:
            - |
              set -euo pipefail
              npx playwright test --list --reporter=json > tests.json
              aws s3 cp s3://\${ARTIFACTS_BUCKET}/durations/pw-ci/durations.json durations.json || echo '{"version":1,"updatedAt":"","tests":{}}' > durations.json
              node planner/dist/index.js --list tests.json --durations durations.json --target-minutes 60 --workers 1 --efficiency 0.8 --max-shards 20 --mode file --out shards.json
              cat shards.json
          resources:
            requests:
              cpu: "1"
              memory: "2Gi"
            limits:
              cpu: "1"
              memory: "2Gi"
          env:
            - name: ARTIFACTS_BUCKET
              value: "<ARTIFACTS_BUCKET>"
            - name: AWS_DEFAULT_REGION
              value: "$REGION"
EOF

kubectl wait --for=condition=Complete job/baseline-run -n "$NAMESPACE" --timeout=1800s
kubectl logs job/baseline-run -n "$NAMESPACE"

# 5. Collect metrics
echo "--- Collecting pod metrics ---"
kubectl top pods -n "$NAMESPACE" --containers || true
kubectl describe nodes -l workload=ci | grep -A 5 "Allocated resources" || true

echo "=== Phase 0 Complete ==="
echo "Check durations.json in S3 for baseline timing data"