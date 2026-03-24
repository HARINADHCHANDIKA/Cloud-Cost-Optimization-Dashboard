##############################################################
# CloudLens — Cloud Cost Dashboard Infrastructure
# Terraform: IAM, SNS Alerts, AWS Budgets, CloudWatch Alarms
##############################################################

terraform {
  required_version = ">= 1.5.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.0" }
  }
}

provider "aws" {
  region = var.aws_region
  default_tags {
    tags = { Project = "cloudlens-dashboard", ManagedBy = "Terraform" }
  }
}

##############################################################
# VARIABLES
##############################################################
variable "aws_region"      { default = "us-east-1" }
variable "account_id"      { description = "AWS Account ID" }
variable "alert_email"     { description = "Email for budget alerts" }
variable "alert_phone"     { description = "Phone number for SMS (e.g. +1XXXXXXXXXX)" }
variable "slack_webhook"   { description = "Slack webhook URL for notifications"; default = "" }
variable "monthly_budget"  { default = 12000 }

##############################################################
# SNS TOPICS — Alert channels
##############################################################

# Email alerts
resource "aws_sns_topic" "budget_alerts" {
  name = "cloudlens-budget-alerts"
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.budget_alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

resource "aws_sns_topic_subscription" "sms" {
  topic_arn = aws_sns_topic.budget_alerts.arn
  protocol  = "sms"
  endpoint  = var.alert_phone
}

# Chatbot for Slack (if configured)
resource "aws_sns_topic" "slack_alerts" {
  name = "cloudlens-slack-alerts"
}

##############################################################
# AWS BUDGETS — with multi-threshold alerts
##############################################################

# Master total budget
resource "aws_budgets_budget" "total_monthly" {
  name         = "Total-Monthly-Budget"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
    subscriber_sns_topic_arns  = [aws_sns_topic.budget_alerts.arn]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
    subscriber_sns_topic_arns  = [aws_sns_topic.budget_alerts.arn]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 110
    threshold_type             = "FORECASTED"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.alert_email]
    subscriber_sns_topic_arns  = [aws_sns_topic.budget_alerts.arn]
  }
}

# EC2 budget
resource "aws_budgets_budget" "ec2" {
  name         = "EC2-Monthly-Budget"
  budget_type  = "COST"
  limit_amount = "3500"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  cost_filter {
    name   = "Service"
    values = ["Amazon Elastic Compute Cloud - Compute"]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_sns_topic_arns  = [aws_sns_topic.budget_alerts.arn]
  }
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_sns_topic_arns  = [aws_sns_topic.budget_alerts.arn]
  }
}

# RDS budget
resource "aws_budgets_budget" "rds" {
  name         = "RDS-Monthly-Budget"
  budget_type  = "COST"
  limit_amount = "2500"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  cost_filter {
    name   = "Service"
    values = ["Amazon Relational Database Service"]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_sns_topic_arns  = [aws_sns_topic.budget_alerts.arn]
  }
}

##############################################################
# COST ANOMALY DETECTION
##############################################################

resource "aws_ce_anomaly_monitor" "service_monitor" {
  name         = "cloudlens-service-monitor"
  monitor_type = "DIMENSIONAL"
  monitor_dimension = "SERVICE"
}

resource "aws_ce_anomaly_subscription" "alerts" {
  name      = "cloudlens-anomaly-alerts"
  frequency = "IMMEDIATE"

  monitor_arn_list = [aws_ce_anomaly_monitor.service_monitor.arn]

  subscriber {
    address = aws_sns_topic.budget_alerts.arn
    type    = "SNS"
  }

  threshold_expression {
    dimension {
      key           = "ANOMALY_TOTAL_IMPACT_ABSOLUTE"
      values        = ["100"]               # Alert if anomaly > $100
      match_options = ["GREATER_THAN_OR_EQUAL"]
    }
  }
}

##############################################################
# IAM — Read-only Cost Explorer access for dashboard
##############################################################

resource "aws_iam_policy" "cost_explorer_readonly" {
  name        = "CloudLensCostExplorerReadOnly"
  description = "Minimal permissions for CloudLens dashboard to read cost data"

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "CostExplorerRead"
        Effect = "Allow"
        Action = [
          "ce:GetCostAndUsage",
          "ce:GetCostForecast",
          "ce:GetDimensionValues",
          "ce:GetAnomalies",
          "ce:GetAnomalyMonitors",
          "ce:GetAnomalySubscriptions",
          "ce:GetRightsizingRecommendation",
          "ce:GetSavingsPlansPurchaseRecommendation",
          "ce:GetSavingsPlansUtilization",
          "ce:GetReservationUtilization",
          "ce:GetReservationCoverage",
          "ce:ListCostAllocationTags",
          "ce:DescribeCostCategoryDefinition",
        ]
        Resource = "*"
      },
      {
        Sid    = "BudgetsRead"
        Effect = "Allow"
        Action = [
          "budgets:DescribeBudgets",
          "budgets:DescribeBudgetActionsForAccount",
          "budgets:ViewBudget",
        ]
        Resource = "arn:aws:budgets::${var.account_id}:budget/*"
      },
      {
        Sid    = "SNSPublish"
        Effect = "Allow"
        Action = ["sns:Publish"]
        Resource = aws_sns_topic.budget_alerts.arn
      }
    ]
  })
}

resource "aws_iam_user" "cloudlens" {
  name = "cloudlens-dashboard"
  tags = { Purpose = "CloudLens Dashboard API access" }
}

resource "aws_iam_user_policy_attachment" "cloudlens" {
  user       = aws_iam_user.cloudlens.name
  policy_arn = aws_iam_policy.cost_explorer_readonly.arn
}

resource "aws_iam_access_key" "cloudlens" {
  user = aws_iam_user.cloudlens.name
}

##############################################################
# CLOUDWATCH ALARMS — Billing metric alarms
##############################################################

# Total billing alarm
resource "aws_cloudwatch_metric_alarm" "billing_warning" {
  alarm_name          = "cloudlens-billing-warning"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 1
  metric_name         = "EstimatedCharges"
  namespace           = "AWS/Billing"
  period              = 86400     # 24 hours (billing metrics update daily)
  statistic           = "Maximum"
  threshold           = var.monthly_budget * 0.8
  alarm_description   = "AWS estimated charges exceed 80% of monthly budget"
  alarm_actions       = [aws_sns_topic.budget_alerts.arn]
  ok_actions          = [aws_sns_topic.budget_alerts.arn]

  dimensions = { Currency = "USD" }
}

resource "aws_cloudwatch_metric_alarm" "billing_critical" {
  alarm_name          = "cloudlens-billing-critical"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 1
  metric_name         = "EstimatedCharges"
  namespace           = "AWS/Billing"
  period              = 86400
  statistic           = "Maximum"
  threshold           = var.monthly_budget
  alarm_description   = "AWS estimated charges EXCEEDED monthly budget"
  alarm_actions       = [aws_sns_topic.budget_alerts.arn]

  dimensions = { Currency = "USD" }
}

# EC2 specific
resource "aws_cloudwatch_metric_alarm" "ec2_charges" {
  alarm_name          = "cloudlens-ec2-charges"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "EstimatedCharges"
  namespace           = "AWS/Billing"
  period              = 86400
  statistic           = "Maximum"
  threshold           = 3500
  alarm_actions       = [aws_sns_topic.budget_alerts.arn]

  dimensions = { ServiceName = "AmazonEC2", Currency = "USD" }
}

##############################################################
# LAMBDA — Daily cost report generator
##############################################################

resource "aws_iam_role" "lambda_cost_report" {
  name = "cloudlens-lambda-cost-report"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Action    = "sts:AssumeRole"
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "lambda_basic" {
  role       = aws_iam_role.lambda_cost_report.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy_attachment" "lambda_ce" {
  role       = aws_iam_role.lambda_cost_report.name
  policy_arn = aws_iam_policy.cost_explorer_readonly.arn
}

# Trigger Lambda every morning at 8 AM UTC
resource "aws_cloudwatch_event_rule" "daily_report" {
  name                = "cloudlens-daily-report"
  description         = "Triggers daily cost report Lambda"
  schedule_expression = "cron(0 8 * * ? *)"
}

resource "aws_cloudwatch_event_target" "daily_report" {
  rule      = aws_cloudwatch_event_rule.daily_report.name
  target_id = "CloudLensDailyReport"
  arn       = aws_lambda_function.daily_report.arn
}

resource "aws_lambda_function" "daily_report" {
  function_name    = "cloudlens-daily-report"
  role             = aws_iam_role.lambda_cost_report.arn
  handler          = "index.handler"
  runtime          = "nodejs20.x"
  timeout          = 60
  filename         = "${path.module}/lambda/daily_report.zip"
  source_code_hash = filebase64sha256("${path.module}/lambda/daily_report.zip")

  environment {
    variables = {
      SNS_TOPIC_ARN  = aws_sns_topic.budget_alerts.arn
      MONTHLY_BUDGET = tostring(var.monthly_budget)
      ACCOUNT_ID     = var.account_id
    }
  }
}

resource "aws_lambda_permission" "allow_eventbridge" {
  statement_id  = "AllowEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.daily_report.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.daily_report.arn
}

##############################################################
# OUTPUTS
##############################################################

output "sns_topic_arn"          { value = aws_sns_topic.budget_alerts.arn }
output "cloudlens_access_key"   { value = aws_iam_access_key.cloudlens.id; sensitive = true }
output "cloudlens_secret_key"   { value = aws_iam_access_key.cloudlens.secret; sensitive = true }
output "anomaly_monitor_arn"    { value = aws_ce_anomaly_monitor.service_monitor.arn }
output "billing_alarm_warning"  { value = aws_cloudwatch_metric_alarm.billing_warning.alarm_name }
