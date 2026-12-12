# ============================================================
# REQUIRED - Must be set before applying
# ============================================================

variable "aws_region" {
  description = "AWS region for all resources"
  type        = string
  default     = "us-east-1"
}

variable "aws_account_id" {
  description = "AWS account ID (used for naming, IAM policies)"
  type        = string
  default     = "123456789012" # REPLACE WITH YOUR ACCOUNT ID
}

variable "project" {
  description = "Project name prefix for all resources"
  type        = string
  default     = "pw-ci"
}

# ============================================================
# TERRAFORM BACKEND (state storage)
# ============================================================

variable "tfstate_bucket_name" {
  description = "S3 bucket for Terraform state (must be globally unique)"
  type        = string
  default     = "pw-ci-tfstate-CHANGEME" # REPLACE with unique name
}

variable "tfstate_lock_table_name" {
  description = "DynamoDB table for state locking"
  type        = string
  default     = "pw-ci-tfstate-lock"
}

# ============================================================
# NETWORK
# ============================================================

variable "vpc_cidr" {
  description = "CIDR block for the VPC"
  type        = string
  default     = "10.0.0.0/16"
}

variable "public_subnet_cidrs" {
  description = "CIDR blocks for public subnets (3 AZs)"
  type        = list(string)
  default     = ["10.0.0.0/20", "10.0.16.0/20", "10.0.32.0/20"]
}

variable "private_subnet_cidrs" {
  description = "CIDR blocks for private subnets (3 AZs)"
  type        = list(string)
  default     = ["10.0.64.0/20", "10.0.80.0/20", "10.0.96.0/20"]
}

# ============================================================
# EKS
# ============================================================

variable "kubernetes_version" {
  description = "Kubernetes version for EKS cluster"
  type        = string
  default     = "1.29"
}

# ============================================================
# KARPENTER
# ============================================================

variable "karpenter_version" {
  description = "Karpenter Helm chart version"
  type        = string
  default     = "1.1.0"
}

variable "max_shards" {
  description = "Maximum number of parallel shards (affects CPU limits, pod caps)"
  type        = number
  default     = 40
}

# ============================================================
# JENKINS
# ============================================================

variable "jenkins_admin_password" {
  description = "Jenkins admin password (use a secret in practice)"
  type        = string
  sensitive   = true
  default     = "changeme123" # CHANGE THIS - use a strong password
}

variable "jenkins_chart_version" {
  description = "Jenkins Helm chart version"
  type        = string
  default     = "5.0.0"
}

# ============================================================
# S3 ARTIFACTS
# ============================================================

variable "artifacts_bucket_name" {
  description = "S3 bucket for test artifacts and reports (must be globally unique)"
  type        = string
  default     = "pw-ci-artifacts-CHANGEME" # REPLACE with unique name
}

# ============================================================
# BUDGET
# ============================================================

variable "monthly_cost_ceiling" {
  description = "Monthly cost ceiling in USD for budget alert"
  type        = number
  default     = 100
}

variable "alert_email" {
  description = "Email address for budget alerts"
  type        = string
  default     = "admin@example.com" # REPLACE with actual email
}

# ============================================================
# COMMON TAGS
# ============================================================

variable "common_tags" {
  description = "Common tags applied to all resources"
  type        = map(string)
  default = {
    project     = "pw-ci"
    managed_by  = "terraform"
    environment = "ci"
  }
}