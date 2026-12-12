controller:
  # Use a dedicated service account for IRSA
  serviceAccount:
    create: true
    name: jenkins
    annotations:
      eks.amazonaws.com/role-arn: <%= oidc_provider_arn %>

  # JCasC configuration
  JCasC:
    configScripts:
      jenkins-config: |
        jenkins:
          systemMessage: "Jenkins for Playwright CI - managed by Terraform"
          numExecutors: 0
          mode: NORMAL
          labelString: ""
          securityRealm:
            local:
              allowsSignup: false
              enableCaptcha: false
              users:
                - id: "admin"
                  password: "<%= jenkins_admin_password %>"
          authorizationStrategy:
            loggedInUsersCanDoEverything:
              allowAnonymousRead: false

        # Kubernetes plugin configuration
        clouds:
          - kubernetes:
              name: "kubernetes"
              serverUrl: "https://kubernetes.default"
              skipTlsVerify: true
              namespace: "jenkins-agents"
              jenkinsUrl: "http://jenkins.jenkins.svc.cluster.local:8080"
              jenkinsTunnel: "jenkins-agent.jenkins.svc.cluster.local:50000"
              credentialsId: "kubernetes"
              maxRequestsPerHost: 32
              containerCap: <%= max_shards + 10 %>
              connectTimeout: 10
              readTimeout: 20
              podTemplates:
                - name: "pw-shard"
                  label: "pw-shard"
                  namespace: "jenkins-agents"
                  serviceAccount: "pw-ci"
                  nodeSelector:
                    workload: "ci"
                  tolerations:
                    - key: "ci"
                      operator: "Equal"
                      value: "true"
                      effect: "NoSchedule"
                  containers:
                    - name: "pw"
                      image: "<%= ecr_repository_url %>:latest"
                      command: "sleep"
                      args: "infinity"
                      ttyEnabled: true
                      resourceRequestCpu: "2"
                      resourceRequestMemory: "8Gi"
                      resourceLimitCpu: "2"
                      resourceLimitMemory: "10Gi"
                      resourceRequestEphemeralStorage: "15Gi"
                      resourceLimitEphemeralStorage: "20Gi"
                      volumes:
                        - emptyDirVolume:
                            mountPath: "/work"
                            memory: false
                            sizeLimit: "15Gi"
                        - emptyDirVolume:
                            mountPath: "/dev/shm"
                            memory: true
                            sizeLimit: "2Gi"
                      envVars:
                        - key: "AWS_DEFAULT_REGION"
                          value: "<%= aws_region %>"
                  instanceCap: <%= max_shards %>
                  idleMinutes: 5
                - name: "pw-planner"
                  label: "pw-planner"
                  namespace: "jenkins-agents"
                  serviceAccount: "pw-ci"
                  nodeSelector:
                    node-type: "system"
                  containers:
                    - name: "pw"
                      image: "<%= ecr_repository_url %>:latest"
                      command: "sleep"
                      args: "infinity"
                      ttyEnabled: true
                      resourceRequestCpu: "1"
                      resourceRequestMemory: "2Gi"
                      resourceLimitCpu: "1"
                      resourceLimitMemory: "2Gi"
                      resourceRequestEphemeralStorage: "5Gi"
                      resourceLimitEphemeralStorage: "10Gi"
                  instanceCap: 2
                  idleMinutes: 5

        # Credentials for Kubernetes plugin (token will be set via Jenkins UI or secret)
        credentials:
          system:
            domainCredentials:
              - domain:
                  global: true
                  credentials:
                    - usernamePassword:
                        id: "kubernetes"
                        username: "jenkins"
                        password: "SET_VIA_JENKINS_UI_OR_SECRET"
                        description: "Kubernetes service account token"

  # Resource limits for controller
  resources:
    requests:
      cpu: "1"
      memory: "2Gi"
    limits:
      cpu: "2"
      memory: "4Gi"

  # Persistence for JENKINS_HOME using EBS CSI
  persistence:
    enabled: true
    storageClass: "gp3"
    size: "100Gi"
    accessMode: "ReadWriteOnce"

  # Java options for larger heap with many parallel branches
  javaOpts: "-Xms2g -Xmx4g -XX:+UseG1GC"

  # Node selector for system nodes
  nodeSelector:
    node-type: "system"

  tolerations:
    - key: "node-type"
      operator: "Equal"
      value: "system"
      effect: "NoSchedule"

agent:
  # Disable the default agent - we use Kubernetes plugin
  enabled: false

# RBAC for Jenkins service account
rbac:
  create: true
  serviceAccountName: jenkins

# Network policy (optional)
networkPolicy:
  enabled: false

# Prometheus metrics
prometheus:
  enabled: true

# Backup (optional)
backup:
  enabled: false