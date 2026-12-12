terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 2.30"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "~> 2.10"
    }
  }
}

provider "aws" {
  region = var.aws_region
}

provider "kubernetes" {
  host                   = var.cluster_endpoint
  cluster_ca_certificate = base64decode(var.cluster_ca_certificate)
  exec {
    api_version = "client.authentication.k8s.io/v1beta1"
    command     = "aws"
    args        = ["eks", "get-token", "--cluster-name", var.cluster_name, "--region", var.aws_region]
  }
}

provider "helm" {
  kubernetes {
    host                   = var.cluster_endpoint
    cluster_ca_certificate = base64decode(var.cluster_ca_certificate)
    exec {
      api_version = "client.authentication.k8s.io/v1beta1"
      command     = "aws"
      args        = ["eks", "get-token", "--cluster-name", var.cluster_name, "--region", var.aws_region]
    }
  }
}

# Namespace for Jenkins
resource "kubernetes_namespace" "jenkins" {
  metadata {
    name = "jenkins"
    labels = {
      "project"     = var.project
      "environment" = "ci"
    }
  }
}

# Namespace for Jenkins agents
resource "kubernetes_namespace" "jenkins_agents" {
  metadata {
    name = "jenkins-agents"
    labels = {
      "project"     = var.project
      "environment" = "ci"
    }
  }
}

# ResourceQuota for jenkins-agents namespace
resource "kubernetes_resource_quota" "jenkins_agents" {
  metadata {
    name      = "jenkins-agents-quota"
    namespace = kubernetes_namespace.jenkins_agents.metadata[0].name
  }
  spec {
    hard = {
      "cpu"                        = "200"
      "memory"                     = "500Gi"
      "pods"                       = "100"
      "services"                   = "10"
      "persistentvolumeclaims"     = "20"
      "requests.ephemeral-storage" = "500Gi"
      "limits.ephemeral-storage"   = "1000Gi"
    }
  }
}

# IRSA role for Jenkins controller (if needed for AWS access)
resource "aws_iam_role" "jenkins_controller" {
  name = "${var.project}-jenkins-controller"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Action = "sts:AssumeRoleWithWebIdentity"
      Effect = "Allow"
      Principal = {
        Federated = var.oidc_provider_arn
      }
      Condition = {
        StringEquals = {
          "${var.oidc_provider_url}/sub" = "system:serviceaccount:jenkins:jenkins"
        }
      }
    }]
  })

  tags = merge(var.common_tags, { Name = "${var.project}-jenkins-controller-role" })
}

# EBS volume for JENKINS_HOME (gp3)
resource "aws_ebs_volume" "jenkins_home" {
  availability_zone = data.aws_availability_zones.available.names[0]
  size              = 100
  type              = "gp3"
  encrypted         = true
  tags              = merge(var.common_tags, { Name = "${var.project}-jenkins-home" })
}

# Wait for PVC to bind, then we'll use the volume
# For simplicity, we'll use the EBS CSI driver to provision dynamically
# but we can also pre-provision and use a static PV/PVC

# Jenkins Helm release
resource "helm_release" "jenkins" {
  name             = "jenkins"
  repository       = "https://charts.jenkins.io"
  chart            = "jenkins"
  version          = var.jenkins_chart_version
  namespace        = kubernetes_namespace.jenkins.metadata[0].name
  create_namespace = false

  values = [
    templatefile("${path.module}/values.yaml.tpl", {
      project                 = var.project
      cluster_name            = var.cluster_name
      oidc_provider_arn       = var.oidc_provider_arn
      oidc_provider_url       = var.oidc_provider_url
      ecr_repository_url      = var.ecr_repository_url
      karpenter_node_role_arn = var.karpenter_node_role_arn
      jenkins_admin_password  = var.jenkins_admin_password
      max_shards              = var.max_shards
      aws_region              = var.aws_region
    })
  ]
}

data "aws_availability_zones" "available" {
  state = "available"
}

output "jenkins_namespace" {
  value = kubernetes_namespace.jenkins.metadata[0].name
}

output "jenkins_agents_namespace" {
  value = kubernetes_namespace.jenkins_agents.metadata[0].name
}