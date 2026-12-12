# Root backend configuration - configure via terraform init -backend-config
terraform {
  backend "s3" {
    # bucket         = "pw-ci-tfstate-YOUR_UNIQUE_NAME"
    # key            = "pw-ci/terraform.tfstate"
    # region         = "us-east-1"
    # dynamodb_table = "pw-ci-tfstate-lock"
    # encrypt        = true
  }
}