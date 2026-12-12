variable "aws_region" {
  description = "AWS region for all resources"
  type        = string
  default     = "us-east-1"
}

variable "project" {
  description = "Project name prefix for all resources"
  type        = string
  default     = "pw-ci"
}

variable "cluster_name" {
  description = "EKS cluster name"
  type        = string
}

variable "cluster_endpoint" {
  description = "EKS cluster endpoint"
  type        = string
}

variable "cluster_ca_certificate" {
  description = "EKS cluster CA certificate (base64 encoded)"
  type        = string
}

variable "oidc_provider_arn" {
  description = "OIDC provider ARN"
  type        = string
}

variable "oidc_provider_url" {
  description = "OIDC provider URL"
  type        = string
}

variable "ecr_repository_url" {
  description = "ECR repository URL for the test image"
  type        = string
}

variable "karpenter_node_role_arn" {
  description = "Karpenter node IAM role ARN"
  type        = string
}

variable "jenkins_admin_password" {
  description = "Jenkins admin password (use a secret in practice)"
  type        = string
  sensitive   = true
}

variable "jenkins_chart_version" {
  description = "Jenkins Helm chart version"
  type        = string
  default     = "5.0.0"
}

variable "max_shards" {
  description = "Maximum number of shards"
  type        = number
  default     = 40
}

variable "common_tags" {
  description = "Common tags applied to all resources"
  type        = map(string)
  default = {
    project     = "pw-ci"
    managed_by  = "terraform"
    environment = "ci"
  }
}