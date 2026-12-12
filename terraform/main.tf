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
  default_tags {
    tags = var.common_tags
  }
}

# ============================================================
# MODULE: Backend (S3 state bucket + DynamoDB lock)
# ============================================================
module "backend" {
  source = "./backend"

  aws_region              = var.aws_region
  project                 = var.project
  tfstate_bucket_name     = var.tfstate_bucket_name
  tfstate_lock_table_name = var.tfstate_lock_table_name
  common_tags             = var.common_tags
}

# ============================================================
# MODULE: Network (VPC, subnets, NAT, S3 gateway)
# ============================================================
module "network" {
  source = "./network"

  aws_region           = var.aws_region
  project              = var.project
  vpc_cidr             = var.vpc_cidr
  public_subnet_cidrs  = var.public_subnet_cidrs
  private_subnet_cidrs = var.private_subnet_cidrs
  common_tags          = var.common_tags
}

# ============================================================
# MODULE: ECR (Container registry for test image)
# ============================================================
module "ecr" {
  source = "./ecr"

  aws_region  = var.aws_region
  project     = var.project
  common_tags = var.common_tags
}

# ============================================================
# MODULE: EKS (Cluster, system node group, add-ons)
# ============================================================
module "eks" {
  source = "./eks"

  aws_region         = var.aws_region
  project            = var.project
  private_subnet_ids = module.network.private_subnet_ids
  kubernetes_version = var.kubernetes_version
  common_tags        = var.common_tags
}

# ============================================================
# MODULE: Karpenter (Autoscaler for CI workloads)
# ============================================================
module "karpenter" {
  source = "./karpenter"

  aws_region              = var.aws_region
  project                 = var.project
  cluster_name            = module.eks.cluster_name
  cluster_endpoint        = module.eks.cluster_endpoint
  cluster_ca_certificate  = module.eks.cluster_ca_certificate
  oidc_provider_arn       = module.eks.oidc_provider_arn
  oidc_provider_url       = module.eks.oidc_provider_url
  karpenter_version       = var.karpenter_version
  max_shards              = var.max_shards
  common_tags             = var.common_tags
}

# ============================================================
# MODULE: Jenkins (Controller on system nodes, JCasC)
# ============================================================
module "jenkins" {
  source = "./jenkins"

  aws_region              = var.aws_region
  project                 = var.project
  cluster_name            = module.eks.cluster_name
  cluster_endpoint        = module.eks.cluster_endpoint
  cluster_ca_certificate  = module.eks.cluster_ca_certificate
  oidc_provider_arn       = module.eks.oidc_provider_arn
  oidc_provider_url       = module.eks.oidc_provider_url
  ecr_repository_url      = module.ecr.repository_url
  karpenter_node_role_arn = module.karpenter.karpenter_node_role_arn
  jenkins_admin_password  = var.jenkins_admin_password
  jenkins_chart_version   = var.jenkins_chart_version
  max_shards              = var.max_shards
  common_tags             = var.common_tags
}

# ============================================================
# MODULE: S3 + IAM (Artifacts bucket, IRSA role for pods)
# ============================================================
module "s3_iam" {
  source = "./s3-iam"

  aws_region        = var.aws_region
  project           = var.project
  bucket_name       = var.artifacts_bucket_name
  oidc_provider_arn = module.eks.oidc_provider_arn
  oidc_provider_url = module.eks.oidc_provider_url
  common_tags       = var.common_tags
}

# ============================================================
# MODULE: Budget (Cost alert)
# ============================================================
module "budget" {
  source = "./budget"

  aws_region             = var.aws_region
  project                = var.project
  monthly_cost_ceiling   = var.monthly_cost_ceiling
  alert_email            = var.alert_email
  common_tags            = var.common_tags
}

# ============================================================
# OUTPUTS
# ============================================================
output "cluster_name" {
  value = module.eks.cluster_name
}

output "cluster_endpoint" {
  value = module.eks.cluster_endpoint
}

output "cluster_ca_certificate" {
  value = module.eks.cluster_ca_certificate
}

output "ecr_repository_url" {
  value = module.ecr.repository_url
}

output "artifacts_bucket_name" {
  value = module.s3_iam.bucket_name
}

output "pw_ci_role_arn" {
  value = module.s3_iam.pw_ci_role_arn
}

output "jenkins_namespace" {
  value = module.jenkins.jenkins_namespace
}