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

variable "tfstate_bucket_name" {
  description = "Name of the S3 bucket for Terraform state (must be globally unique)"
  type        = string
  default     = "pw-ci-tfstate-XXXXXXXXXX" # Replace with unique name
}

variable "tfstate_lock_table_name" {
  description = "Name of the DynamoDB table for state locking"
  type        = string
  default     = "pw-ci-tfstate-lock"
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