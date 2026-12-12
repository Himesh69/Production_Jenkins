terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region = var.aws_region
}

# S3 bucket for artifacts and reports
resource "aws_s3_bucket" "pw_ci" {
  bucket = var.bucket_name
}

resource "aws_s3_bucket_server_side_encryption_configuration" "pw_ci" {
  bucket = aws_s3_bucket.pw_ci.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "AES256"
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_versioning" "pw_ci" {
  bucket = aws_s3_bucket.pw_ci.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "pw_ci" {
  bucket = aws_s3_bucket.pw_ci.id

  rule {
    id     = "blobs-and-artifacts"
    status = "Enabled"

    filter {
      prefix = "blobs/"
    }

    expiration {
      days = 3
    }

    noncurrent_version_expiration {
      noncurrent_days = 3
    }
  }

  rule {
    id     = "html-reports"
    status = "Enabled"

    filter {
      prefix = "reports/"
    }

    expiration {
      days = 90
    }

    noncurrent_version_expiration {
      noncurrent_days = 30
    }
  }

  rule {
    id     = "durations-json"
    status = "Enabled"

    filter {
      prefix = "durations/"
    }

    expiration {
      days = 365
    }

    noncurrent_version_expiration {
      noncurrent_days = 90
    }
  }
}

resource "aws_s3_bucket_public_access_block" "pw_ci" {
  bucket = aws_s3_bucket.pw_ci.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# IRSA role for shard/merge pods (pw-ci)
data "aws_iam_policy_document" "pw_ci_assume_role" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    effect  = "Allow"
    principals {
      type        = "Federated"
      identifiers = [var.oidc_provider_arn]
    }
    condition {
      test     = "StringEquals"
      variable = "${var.oidc_provider_url}/sub"
      values = [
        "system:serviceaccount:jenkins-agents:pw-ci",
        "system:serviceaccount:jenkins-agents:default"
      ]
    }
  }
}

resource "aws_iam_role" "pw_ci" {
  name               = "${var.project}-pw-ci"
  assume_role_policy = data.aws_iam_policy_document.pw_ci_assume_role.json
  tags               = merge(var.common_tags, { Name = "${var.project}-pw-ci-role" })
}

data "aws_iam_policy_document" "pw_ci_s3" {
  statement {
    sid    = "AllowRunPrefixAccess"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:ListBucket"
    ]
    resources = [
      "arn:aws:s3:::${var.bucket_name}",
      "arn:aws:s3:::${var.bucket_name}/*"
    ]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values = [
        "blobs/${var.project}/*",
        "reports/${var.project}/*",
        "durations/${var.project}/*"
      ]
    }
  }
}

resource "aws_iam_policy" "pw_ci_s3" {
  name   = "${var.project}-pw-ci-s3"
  policy = data.aws_iam_policy_document.pw_ci_s3.json
}

resource "aws_iam_role_policy_attachment" "pw_ci_s3" {
  role       = aws_iam_role.pw_ci.name
  policy_arn = aws_iam_policy.pw_ci_s3.arn
}

output "bucket_name" {
  value = aws_s3_bucket.pw_ci.id
}

output "bucket_arn" {
  value = aws_s3_bucket.pw_ci.arn
}

output "pw_ci_role_arn" {
  value = aws_iam_role.pw_ci.arn
}

output "pw_ci_role_name" {
  value = aws_iam_role.pw_ci.name
}