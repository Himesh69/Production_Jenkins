# Spec: Time-Aware Parallel Playwright Pipeline on Jenkins + EKS

Status: Draft v3 (cluster, Jenkins and pipeline are all built from scratch; some items still unconfirmed, see section 12)
Owner: Himesh
Audience: this file is the single source of context for a coding agent (and humans) building the project. Read all of it before changing anything.
Inspired by: [RunWright](https://github.com/PramodKumarYadav/runwright), a GitHub Action that splits Playwright tests by recorded duration. Its logic is ported to Jenkins; the action itself is not reused (it depends on GitHub Actions outputs, matrix and cache).

---

## 1. Problem

A QA team tests a production-grade web application (it uses FFmpeg) with Playwright (TypeScript) in headless Chromium. CI is Jenkins running on Kubernetes (EKS).

- About 800 UI test cases. `fullyParallel` is on.
- Agent pod limits: 2 CPU, 10 GB memory.
- The full pipeline takes roughly 16 hours.
- Pods run out of storage (ffmpeg temp files, videos, traces, screenshots).
- VM and node management is costly and manual.
- Dependency caching alone will not fix it. Install time is not the bottleneck.

Suspected causes, to be confirmed in Phase 0: uneven split of work, too few concurrent pods, disk filling up, CPU starvation of Chromium plus ffmpeg, serial pipeline stages, queueing for capacity.

## 2. Goals

1. Full suite finishes in about 60 minutes wall time. Pod count scales with test load, so wall time stays near the target as the suite grows.
2. No pod fails from storage exhaustion.
3. Nodes are ephemeral: up for the run, gone after. Spot where safe.
4. Cost follows work done (CPU-hours), not idle capacity.
5. One merged Playwright HTML report per run, served from S3, plus per-test timing data saved for the next run.

## 3. Non-goals

- Rewriting tests or changing the application under test.
- Replacing Jenkins (Argo Workflows or Tekton may be a later option).
- Multi-account or multi-region setup. One AWS account, one region.
- Multi-browser matrix. Chromium only.

## 4. Current state and decisions

| Topic | Value |
|---|---|
| Cluster | AWS EKS. Does not exist; create from scratch with Terraform. |
| Jenkins | Does not exist; install on the new cluster with the official Helm chart, Kubernetes plugin, and configuration as code (JCasC). |
| Jenkinsfile and agent pod YAML | Do not exist. Build from scratch. |
| Playwright / Node | Latest. Pin exact versions in `package.json` and the image tag at build time. |
| Browser | Chromium only |
| Suite | About 800 tests, `fullyParallel: true` |
| Target wall time | 60 minutes |
| Artifact store | AWS S3 |
| HTML report | Served from S3 |
| Timing data | None exists. Phase 0 creates the first `durations.json`. |
| Compliance limits on spot or S3 retention | None |
| Splitting method | Duration-based bin packing, not `--shard` |
| Priority | Least wall time. Default mode is per-test distribution (allowed because `fullyParallel` is on). |
| Node scaling | Karpenter, installed by us. Small on-demand managed node group for system pods and the Jenkins controller; Karpenter `NodePool` for CI shard pods. |

The 16 hour figure comes from the team's original environment. Baseline is measured again on the new cluster (Phase 0).

Unconfirmed (do not assume; see section 12): test data isolation between tests, whether the app under test tolerates the extra concurrent load, the network path from the new cluster to the app under test, AWS region and account, monthly cost ceiling.

## 5. Architecture

```
git push / schedule / manual
  -> Jenkins controller (stable, no test work)
     Stage 1  PLAN     small pod
        playwright test --list --reporter=json
        + durations.json from S3
        -> pack tests into N shards (LPT) -> shards.json
     Stage 2  RUN      N parallel pods (2 CPU / 10 Gi / ephemeral-storage limit)
        each pod runs only its tests, --reporter=blob
        uploads blob report + failure-only artifacts to S3
     Stage 3  MERGE    small pod
        download blobs -> playwright merge-reports -> HTML -> S3
     Stage 4  LEARN    same pod as MERGE
        per-test durations from merged JSON -> update durations.json in S3
  -> pods end, Karpenter removes nodes
```

Rule: the planner and every shard pod run the same commit and the same image. Test identifiers (file and line) are only valid for that commit.

### 5.1 Sizing math

```
total_load_ms = sum(duration of every test to run)
N = ceil( total_load_ms / (target_ms * workers_per_pod * efficiency) )
N = min(N, MAX_SHARDS)
```

- `workers_per_pod` starts at 1 (2 CPU, Chromium plus ffmpeg). Phase 0 compares 1 vs 2.
- `efficiency` starts at 0.8 (headroom for startup, skew, retries).
- Illustration only, not measured: if the average test takes 60 s, total load is 800 min; with 1 worker, 60 min target and 0.8 efficiency, N = ceil(800 / 48) = 17 pods.
- The longest single test (or spec file in file mode) must be shorter than the target. If not, split that test first.

## 6. Components

### 6.1 Planner (`planner/`)

Node + TypeScript. No bash/jq loops. Unit tested.

CLI:

```
node planner/dist/index.js \
  --list tests.json \
  --durations durations.json \
  --target-minutes 60 \
  --workers 1 \
  --efficiency 0.8 \
  --max-shards 40 \
  --mode test|file \
  --out shards.json
```

Algorithm (LPT):
1. Parse the Playwright `--list --reporter=json` output into a flat list of tests: `{ project, file, line, title, key }`.
2. Look up each test's duration in `durations.json`. If missing, use the median of known durations and record it in `unknownTests`. Never fail the run for a missing entry.
3. Mode `test`: unit = one test. Mode `file`: unit = one spec file (sum of its tests per project). Use `file` when tests inside a file depend on each other.
4. Compute N (section 5.1). Sort units by duration descending. Assign each to the shard with the smallest current load.
5. Write `shards.json` and print a summary: predicted time per shard, skew (max/avg), unknown count.
6. Exit non-zero only for real errors (bad input, zero tests when tests were expected).

`shards.json`:

```json
{
  "version": 1,
  "commit": "<git sha>",
  "mode": "test",
  "workers": 1,
  "targetMinutes": 60,
  "predicted": { "maxShardMs": 0, "avgShardMs": 0, "unknownTests": 0 },
  "shards": {
    "1": { "chromium": ["tests/a.spec.ts:12", "tests/b.spec.ts:40"] },
    "2": { "chromium": ["tests/c.spec.ts:7"] }
  }
}
```

`durations.json`:

```json
{
  "version": 1,
  "updatedAt": "2026-12-12T00:00:00Z",
  "tests": {
    "chromium|tests/a.spec.ts|Suite > test title": { "ms": 42000, "samples": 5 }
  }
}
```

- Key = `project|file|full title`. Do not use line numbers in the key (they shift).
- Update rule: exponential moving average (for example 0.7 old, 0.3 new) of passed-test durations. Ignore failed or retried attempts for timing. Prune keys not seen in the last 30 days.

### 6.2 Shard execution

- Select tests per shard by file and line (`file:line`), or by a test-list file if the pinned Playwright version supports `--test-list`. Prefer `--test-list` when available (avoids long command lines). Check the pinned version's CLI before choosing.
- Command shape:

```
npx playwright test <selection> --project=chromium --reporter=blob --workers=$WORKERS
```

- Blob output goes to a per-shard directory (`blob-report/`), then is uploaded to `s3://<bucket>/<job>/<build>/blobs/shard-<id>/`.
- Do not pass `--shard`. It defeats time-based splitting.
- Retries: `retries: 1` in CI config. Pod-loss retry (spot interruption) is a Jenkins-level retry of the whole shard, once.
- Shard exit code does not stop other shards. Merge always runs.

### 6.3 Playwright CI config (`playwright.config.ts`, CI branch)

- `fullyParallel: true`, `workers` from env (`WORKERS`, default 1).
- `video: 'retain-on-failure'`, `trace: 'retain-on-failure'`, `screenshot: 'only-on-failure'`.
- `reporter`: `blob` in shards. In the merge pod: `html` and `json`.
- `outputDir` under a size-limited volume (section 6.4).
- ffmpeg temp files: write under the same size-limited volume and delete per spec in `afterEach` where files are large.

### 6.4 Pod template (Jenkins Kubernetes plugin)

Image: a project image built from the official `mcr.microsoft.com/playwright:<version>-<distro>` tag that matches the pinned `@playwright/test` version, plus ffmpeg and project dependencies installed at build time. No browser download at run time.

Starting values (tune after Phase 0):

```yaml
apiVersion: v1
kind: Pod
metadata:
  labels: { app: pw-shard }
spec:
  restartPolicy: Never
  serviceAccountName: pw-ci            # IRSA, S3 access limited to the run prefix
  tolerations:
    - { key: ci, operator: Equal, value: "true", effect: NoSchedule }
  nodeSelector: { workload: ci }
  containers:
    - name: pw
      image: <ecr>/pw-tests:<tag>
      command: ["sleep", "infinity"]   # Jenkins runs steps inside
      resources:
        requests: { cpu: "2", memory: 8Gi, ephemeral-storage: 15Gi }
        limits:   { cpu: "2", memory: 10Gi, ephemeral-storage: 20Gi }
      volumeMounts:
        - { name: work, mountPath: /work }
        - { name: shm,  mountPath: /dev/shm }
  volumes:
    - name: work
      emptyDir: { sizeLimit: 15Gi }
    - name: shm
      emptyDir: { medium: Memory, sizeLimit: 2Gi }
```

- Planner and merge pods use a small template (1 CPU, 2 Gi) on the same pool or the controller's pool.
- CPU limit equals request (Guaranteed QoS). If Phase 0 shows throttling hurting tests, test raising CPU instead of adding workers.

### 6.5 Jenkinsfile

Scripted pipeline (or declarative with `script {}`) because the `parallel` map is built at runtime.

Parameters: `TARGET_MINUTES` (60), `MAX_SHARDS`, `MODE` (`test` or `file`), `PW_ARGS` (project or grep filters), `BASELINE` (bool; when true run with a fixed shard count and refresh `durations.json` only).

Flow:
1. Plan: checkout, build or pull image, run planner, read `shards.json`, stash it.
2. Run: for each shard id, a `parallel` branch with its own `podTemplate`; `retry(2)` only for agent or pod failures, not test failures; `catchError(buildResult: 'UNSTABLE', stageResult: 'FAILURE')` around the test step; `finally` uploads blob and artifacts.
3. Merge: download blobs, `npx playwright merge-reports --reporter html,json`, upload report to `s3://<bucket>/reports/<job>/<build>/`, put the S3 report URL in the build description.
4. Learn: run the duration updater on the merged JSON, write a new version of `durations.json` (S3 versioning on).
5. Result: UNSTABLE for test failures; FAILED for planner, infra, or merge errors.

Jenkins settings to check or raise: Kubernetes plugin `containerCap` and per-pod-template instance cap (at least `MAX_SHARDS`), namespace `ResourceQuota`, controller heap sized for many parallel branches.

### 6.6 Infrastructure (built from scratch with Terraform)

One AWS account, one region (`<region>`, see section 12). Terraform with remote state (S3 bucket with locking). One root module per layer so each layer can be planned on its own. Everything tagged `project=pw-ci`.

Layers, in apply order:

1. Network: VPC across 3 AZs, private subnets for nodes, public subnets for load balancers, one NAT gateway (cheaper; single-AZ risk accepted), S3 gateway endpoint (free; keeps S3 traffic off the NAT).
2. ECR: repository for the test image, lifecycle rule keeps the last N images.
3. EKS: control plane, OIDC provider (for IRSA), managed node group `system` (2 small on-demand nodes for CoreDNS, Karpenter and the Jenkins controller), core add-ons (VPC CNI, CoreDNS, kube-proxy, EBS CSI driver).
4. Karpenter: controller via Helm on the `system` nodes, controller and node IAM roles, SQS queue for spot interruption events, `EC2NodeClass` and `NodePool` `ci`:
   - label `workload=ci`, taint `ci=true:NoSchedule`
   - capacity types `spot` and `on-demand` (spot preferred, on-demand fallback)
   - instance sizes that pack 2 CPU pods well (8 to 16 vCPU)
   - consolidation when empty after a short delay, scale to zero
   - CPU limit about `MAX_SHARDS * 2` plus planner headroom
   - root volume 100 to 200 GiB gp3 (image layers plus `emptyDir`)
5. Jenkins: official Helm chart in namespace `jenkins`, controller on the `system` nodes, EBS gp3 volume for `JENKINS_HOME`, Kubernetes plugin preconfigured through JCasC (kept in git), agent namespace `jenkins-agents` with a `ResourceQuota`. Admin password comes from a Kubernetes secret, never from the repo. First access by `kubectl port-forward`; ALB ingress and auth are an open decision.
6. S3 and IAM: bucket with versioning, lifecycle rules (blobs and artifacts 3 days, HTML reports 30 to 90 days), block public access, server-side encryption. IRSA role `pw-ci` for shard and merge pods (put, get, list on run prefixes only). No static keys.
7. Report access: pre-signed URLs generated by Jenkins, or CloudFront with origin access control. Open decision (section 12).

Cost controls: `system` node group fixed size, Karpenter CPU limit, AWS Budgets alert at the agreed monthly ceiling, and a documented `terraform destroy` order for tear-down. The EKS control plane and NAT gateway cost money while idle; the CI node pool does not.

## 7. Phases and tasks

**Phase A: Infrastructure bootstrap (new, do first)**
- [ ] Terraform backend (state bucket and locking).
- [ ] Network layer, ECR, EKS with `system` node group and add-ons. Show `terraform plan` and wait for approval before each apply.
- [ ] Karpenter, `EC2NodeClass`, `NodePool` `ci`. Check: a test pod with the `ci` toleration triggers a node, and the node leaves after the pod ends.
- [ ] Jenkins via Helm and JCasC. Check: a trivial pipeline runs a pod on a `ci` node.
- [ ] S3 bucket, lifecycle, IRSA role. Check: a pod uploads and downloads with no static keys.
- [ ] Budget alert.

**Phase 0: Measure (baseline). Do this before building the planner.**
- [ ] Confirm the new cluster can reach the app under test and a trivial Playwright test passes from a shard pod.
- [ ] Confirm the first full run produces JSON per-test timings (Playwright JSON reporter).
- [ ] Run the full suite with a fixed shard count (for example 20 shards, file mode, no packing) to get the first `durations.json`.
- [ ] Record per pod: peak memory, CPU throttling (`container_cpu_cfs_throttled_seconds_total`), disk used at end, Pending time, evictions.
- [ ] Compare `workers=1` vs `workers=2` on a sample of heavy ffmpeg specs.
- [ ] Output: total load, slowest test, slowest file, where the 16 hours go.

**Phase 1: Planner**
- [ ] Parser for `--list --reporter=json`.
- [ ] LPT packer, file and test modes, N computation, cap.
- [ ] Unknown-test handling (median).
- [ ] Duration updater (EMA, prune).
- [ ] Unit tests: balanced shards, one huge test, unknown tests, empty list, cap hit, duplicate titles.
- [ ] Dry-run summary output.

**Phase 2: Pipeline on a small slice**
- [ ] Jenkinsfile with Plan, Run, Merge, Learn on 4 to 8 shards.
- [ ] Pod templates, image build.
- [ ] S3 upload, merged HTML report, build description link.

**Phase 3: Infra tuning**
- [ ] Tune `NodePool` limits, instance types, and quotas for the full shard count.
- [ ] Verify spot nodes appear, tests schedule on them, nodes disappear after the run.

**Phase 4: Full scale and tuning**
- [ ] Full suite with computed N. Compare against 60 minutes.
- [ ] Tune `efficiency`, `workers`, pod size, `MAX_SHARDS`.
- [ ] Check test independence: any failures that appear only in parallel are data-sharing bugs; fix them or move those specs to file mode.

**Phase 5: Hardening**
- [ ] Spot-interruption retry test (kill a node mid-run).
- [ ] Alert when shard skew above 1.3 or when unknown tests above 5 percent.
- [ ] Flaky-test quarantine list.
- [ ] Runbook and README.

## 8. Acceptance criteria

- Full suite wall time at or below 60 minutes (p90 over 5 runs).
- Slowest shard within 1.3x of the average shard time.
- Zero storage evictions over 10 consecutive runs.
- CI nodes gone within 10 minutes after the run ends.
- One merged HTML report in S3, linked from the Jenkins build.
- `durations.json` updated after each successful full run.
- Cost per run measured and lower than the current approach at equal coverage.
- No static AWS credentials anywhere.

## 9. Constraints for the implementing agent

- Infrastructure is created from scratch with Terraform and Helm, following section 6.6. Run `terraform plan` and show it. Never run `terraform apply`, `helm install` against a real cluster, or any command that creates billable AWS resources without explicit user approval for that step.
- Never run `terraform destroy` or delete cloud resources without explicit approval.
- No secrets in the repo. Use IRSA and Jenkins credentials.
- Keep planner logic pure and testable; keep Jenkins and Kubernetes specifics out of it.
- Pin versions. Image tag, `@playwright/test`, and browser build must match.
- Prefer small commits per phase. Commit and PR text written normally.

## 10. Risks

| Risk | Mitigation |
|---|---|
| One test or file longer than the target | Split it; target must exceed the slowest unit |
| Timing drift | Update durations each run; prune stale keys; show unknown-test percent |
| 2 CPU too small for Chromium plus ffmpeg | Phase 0 test; try 4 CPU shards if wall time drops more than cost rises |
| Tests share accounts or data across parallel runs | `fullyParallel` already on suggests independence on one machine, but unconfirmed across pods; Phase 4 check; fall back to file mode |
| App under test slows down under about N concurrent sessions | Cap `MAX_SHARDS`; watch app latency during Phase 4 |
| Spot interruptions | Pod-loss retry; on-demand fallback in the `NodePool` |
| Jenkins controller overloaded by many parallel branches | Keep controller light; set caps; avoid heavy steps on the controller |
| Large image pulls slow shard start | Slim image; optional pre-pull DaemonSet; same tag on all shards |

## 11. Deliverables

- `planner/` (TypeScript, tests, CLI).
- `Jenkinsfile`.
- Pod templates (YAML).
- Dockerfile for the test image.
- Playwright CI config changes.
- Terraform: network, ECR, EKS, Karpenter, S3, IRSA roles, budget alert. Helm values and JCasC for Jenkins.
- Runbook and README.

## 12. Open items

| # | Item | Status |
|---|---|---|
| 1 | Test data and account isolation between parallel tests | Not confirmed. Check in Phase 4; keep `MODE=file` as fallback. |
| 2 | App under test tolerates the added parallel load | Assumed yes, not confirmed. Monitor in Phase 4. |
| 3 | AWS account, region, and VPC CIDR | Not confirmed. Needed before Phase A. |
| 4 | Network path from the new cluster to the app under test (public URL, VPN, peering) | Not confirmed. Blocks Phase 0. |
| 5 | Jenkins access: port-forward only, or ALB with domain and auth | Decide before Phase 2 ends. |
| 6 | How the team opens the HTML report from S3 (pre-signed URL, CloudFront) | Decide before Phase 2 ends. |
| 7 | Monthly AWS cost ceiling for the budget alert | Not confirmed. Needed before Phase A. |
| 8 | Terraform state location (new S3 bucket in the same account assumed) | Assumed; confirm. |
