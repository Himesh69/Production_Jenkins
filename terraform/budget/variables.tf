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

variable "monthly_cost_ceiling" {
  description = "Monthly cost ceiling in USD for budget alert"
  type        = number
  default     = 100
}

variable "alert_email" {
  description = "Email address for budget alerts"
  type        = string
  default     = "admin@example.com" # Replace with actual email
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