#!/usr/bin/env groovy
/**
 * Jenkinsfile for Time-Aware Parallel Playwright Pipeline
 *
 * Stages: PLAN -> RUN (parallel shards) -> MERGE -> LEARN
 *
 * Parameters:
 *   TARGET_MINUTES  - Target wall time (default: 60)
 *   MAX_SHARDS      - Maximum shards (default: 40)
 *   MODE            - Sharding mode: 'test' or 'file' (default: 'test')
 *   PW_ARGS         - Additional Playwright args (e.g., --project=chromium --grep=@smoke)
 *   BASELINE        - Run fixed shard count to refresh durations.json only (default: false)
 */

// Load pod templates from files
def loadPodTemplate(String name) {
    def template = readFile "pod-templates/${name}.yaml"
    return template
        .replace('<ECR_URL>', env.ECR_REPOSITORY_URL)
        .replace('<TAG>', env.BUILD_TAG)
        .replace('<AWS_REGION>', env.AWS_DEFAULT_REGION ?: 'us-east-1')
}

def shardPodTemplate = loadPodTemplate('shard')
def plannerPodTemplate = loadPodTemplate('planner')

pipeline {
    agent none

    options {
        timeout(time: 3, unit: 'HOURS')
        buildDiscarder(logRotator(numToKeepStr: '20'))
        timestamps()
        ansiColor('xterm')
    }

    parameters {
        string(name: 'TARGET_MINUTES', defaultValue: '60', description: 'Target wall time in minutes')
        string(name: 'MAX_SHARDS', defaultValue: '40', description: 'Maximum number of shards')
        choice(name: 'MODE', choices: ['test', 'file'], description: 'Sharding mode: test (per-test) or file (per-spec-file)')
        string(name: 'PW_ARGS', defaultValue: '', description: 'Additional Playwright CLI args')
        booleanParam(name: 'BASELINE', defaultValue: false, description: 'Run fixed shard count to refresh durations.json only')
    }

    environment {
        // Injected via Jenkins credentials / IRSA
        AWS_DEFAULT_REGION = 'us-east-1'
        ECR_REPOSITORY_URL = '<ECR_REPOSITORY_URL>'
        ARTIFACTS_BUCKET = '<ARTIFACTS_BUCKET>'
        PROJECT_NAME = 'pw-ci'
    }

    stages {
        stage('Checkout') {
            agent { label 'pw-planner' }
            steps {
                checkout scm
                sh 'git rev-parse HEAD > commit.txt'
                stash name: 'commit', includes: 'commit.txt'
            }
        }

        stage('PLAN') {
            agent { label 'pw-planner' }
            steps {
                unstash 'commit'
                script {
                    def commit = readFile('commit.txt').trim()
                    env.GIT_COMMIT = commit

                    // Build or pull test image
                    sh """
                        aws ecr get-login-password --region ${AWS_DEFAULT_REGION} | \\
                        docker login --username AWS --password-stdin ${ECR_REPOSITORY_URL}
                        docker build -t ${ECR_REPOSITORY_URL}:${BUILD_TAG} .
                        docker push ${ECR_REPOSITORY_URL}:${BUILD_TAG}
                    """

                    // Generate test list
                    sh """
                        docker run --rm \
                            -v ${PWD}:/work \
                            -w /work \
                            ${ECR_REPOSITORY_URL}:${BUILD_TAG} \
                            npx playwright test --list --reporter=json > tests.json
                    """

                    // Download durations.json from S3
                    sh """
                        aws s3 cp s3://${ARTIFACTS_BUCKET}/durations/${PROJECT_NAME}/durations.json durations.json || \\
                        echo '{"version":1,"updatedAt":"","tests":{}}' > durations.json
                    """

                    // Run planner
                    def plannerArgs = """
                        --list tests.json \
                        --durations durations.json \
                        --target-minutes ${TARGET_MINUTES} \
                        --workers 1 \
                        --efficiency 0.8 \
                        --max-shards ${MAX_SHARDS} \
                        --mode ${MODE} \
                        --out shards.json
                    """.trim()

                    sh "node planner/dist/index.js ${plannerArgs}"

                    // Read shards.json and compute shard count
                    def shardsJson = readJSON file: 'shards.json'
                    def numShards = shardsJson.shards.size()
                    env.NUM_SHARDS = numShards.toString()

                    echo "Planned ${numShards} shards"
                    echo "Predicted max: ${shardsJson.predicted.maxShardMs}ms, avg: ${shardsJson.predicted.avgShardMs}ms"
                    echo "Unknown tests: ${shardsJson.predicted.unknownTests}"

                    // Stash for RUN stage
                    stash name: 'shards', includes: 'shards.json'
                    stash name: 'tests-list', includes: 'tests.json'
                }
            }
        }

        stage('RUN') {
            when {
                expression { return params.BASELINE == false || env.NUM_SHARDS?.toInteger() > 0 }
            }
            parallel {
                // Dynamic parallel branches - one per shard
                // This is a placeholder; actual parallel map is built in script block below
            }
        }
    }

    // Post-build actions
    post {
        always {
            cleanWs()
        }
        failure {
            echo 'Pipeline failed'
        }
        unstable {
            echo 'Pipeline unstable (test failures)'
        }
    }
}

// Scripted pipeline for dynamic parallel execution
// This runs after the declarative stages above
script {
    // Wait for PLAN stage to complete and get NUM_SHARDS
    // In practice, this would be in a script block within the RUN stage
    // or use a separate scripted pipeline entirely

    // For now, the declarative pipeline above handles PLAN
    // The RUN stage needs dynamic parallel - we use a scripted approach
}

// Actual dynamic parallel implementation
def runShards(Map shardsJson, String commit, String mode) {
    def shardIds = shardsJson.shards.keySet() as List<String>
    def branches = [:]

    for (shardId in shardIds) {
        branches["shard-${shardId}"] = {
            stage("RUN shard ${shardId}") {
                podTemplate(yaml: shardPodTemplate) {
                    node('pw-shard') {
                        // Checkout and stash
                        checkout scm
                        unstash 'tests-list'

                        // Get test selection for this shard
                        def shardTests = shardsJson.shards[shardId]
                        def selection = shardTests['chromium']?.join(' ') ?: ''

                        if (!selection) {
                            echo "No tests assigned to shard ${shardId}, skipping"
                            return
                        }

                        // Run tests with blob reporter
                        def testCmd = """
                            npx playwright test ${selection} \
                                --project=chromium \
                                --reporter=blob \
                                --workers=\${WORKERS:-1} \
                                ${params.PW_ARGS}
                        """.trim()

                        // Retry only for pod/agent failures, not test failures
                        retry(2) {
                            catchError(buildResult: 'UNSTABLE', stageResult: 'FAILURE') {
                                sh testCmd
                            }
                        }

                        // Upload blob report and failure artifacts
                        def runId = "${env.JOB_NAME}/${env.BUILD_NUMBER}"
                        sh """
                            aws s3 sync blob-report/ s3://${ARTIFACTS_BUCKET}/blobs/${runId}/shard-${shardId}/ --delete
                            # Upload failure artifacts (videos, traces, screenshots)
                            find test-results -name '*.webm' -o -name '*.trace.zip' -o -name '*.png' | \\
                            while read f; do \\
                                aws s3 cp "\$f" s3://${ARTIFACTS_BUCKET}/artifacts/${runId}/shard-${shardId}/\${f#test-results/}; \\
                            done || true
                        """
                    }
                }
            }
        }
    }

    parallel branches
}

def mergeReports(String runId) {
    stage('MERGE') {
        podTemplate(yaml: plannerPodTemplate) {
            node('pw-planner') {
                // Download all blob reports
                sh """
                    aws s3 sync s3://${ARTIFACTS_BUCKET}/blobs/${runId}/ ./blobs-download/ --delete
                """

                // Merge reports
                sh """
                    npx playwright merge-reports --reporter=html,json ./blobs-download/shard-*/blob-report -o merged-report
                """

                // Upload merged HTML report
                def reportUrl = "s3://${ARTIFACTS_BUCKET}/reports/${runId}/"
                sh """
                    aws s3 sync merged-report/ ${reportUrl} --delete
                """

                // Generate pre-signed URL for the report
                def presignedUrl = sh(
                    script: "aws s3 presign ${reportUrl}index.html --expires-in 604800",
                    returnStdout: true
                ).trim()

                // Set build description with report link
                currentBuild.description = "<a href='${presignedUrl}' target='_blank'>Playwright HTML Report</a>"

                // Save merged JSON for LEARN stage
                stash name: 'merged-json', includes: 'merged-report/*.json'
            }
        }
    }
}

def updateDurations(String runId) {
    stage('LEARN') {
        podTemplate(yaml: plannerPodTemplate) {
            node('pw-planner') {
                unstash 'merged-json'

                // Extract per-test durations from merged JSON and update durations.json
                // This would use the planner's duration updater logic
                sh """
                    node planner/dist/durations-updater.js \
                        --input merged-report/*.json \
                        --durations durations.json \
                        --out durations.json
                """

                // Upload updated durations.json (S3 versioning enabled)
                sh """
                    aws s3 cp durations.json s3://${ARTIFACTS_BUCKET}/durations/${PROJECT_NAME}/durations.json
                """
            }
        }
    }
}

// Example of how to wire it all together in a scripted pipeline
/*
def runPipeline() {
    // PLAN stage runs first
    // ...

    def shardsJson = readJSON file: 'shards.json'
    def runId = "${env.JOB_NAME}/${env.BUILD_NUMBER}"

    // RUN stage
    runShards(shardsJson, env.GIT_COMMIT, params.MODE)

    // MERGE stage
    mergeReports(runId)

    // LEARN stage
    updateDurations(runId)
}
*/