# 📊 CloudLens — Cloud Cost Optimization Dashboard

> **Internship Cloud Project #7** | A production-grade cloud cost monitoring and optimization dashboard using **AWS Cost Explorer API**, with real-time budget alerts via **SNS**, anomaly detection, rightsizing recommendations, and a custom analytics dashboard.

![AWS](https://img.shields.io/badge/AWS-Cost_Explorer-FF9900?style=flat&logo=amazon-aws)
![Terraform](https://img.shields.io/badge/IaC-Terraform-7B42BC?style=flat&logo=terraform)
![Node.js](https://img.shields.io/badge/Backend-Node.js_20-339933?style=flat&logo=node.js)
![Lambda](https://img.shields.io/badge/Alerts-AWS_Lambda-FF9900?style=flat&logo=aws-lambda)

---

## 🎯 Project Objective

Build a dashboard to monitor and optimize cloud usage and costs by:
- Integrating with **AWS Cost Explorer API** for real cost data
- Visualizing costs with a custom analytics dashboard (Chart.js)
- Implementing **budget alerts** via AWS Budgets + SNS + CloudWatch
- Providing **AI-powered optimization tips** (rightsizing, reserved instances, idle resources)
- Detecting **cost anomalies** automatically

---

## 📐 Architecture

```
┌─────────────────────────────────────────────────────┐
│                   DATA SOURCES                       │
│                                                      │
│  AWS Cost Explorer API    AWS Budgets API            │
│       ↓                        ↓                    │
│  • GetCostAndUsage        • DescribeBudgets          │
│  • GetCostForecast        • Budget Thresholds        │
│  • GetAnomalies                                      │
│  • GetRightsizing                                    │
└──────────────────┬──────────────────────────────────┘
                   │
                   ▼
┌──────────────────────────────────────────────────────┐
│              CloudLens Backend API                    │
│              Node.js + Express                        │
│                                                      │
│  /api/costs/summary        → KPI cards               │
│  /api/costs/daily          → Trend chart             │
│  /api/costs/services       → Service table           │
│  /api/costs/by-region      → Region breakdown        │
│  /api/costs/forecast       → Forecast chart          │
│  /api/anomalies            → Anomaly feed            │
│  /api/budgets              → Budget meters           │
│  /api/recommendations/*    → Optimization tips       │
└──────────────────┬───────────────────────────────────┘
                   │
                   ▼
┌─────────────────────────────────────────────────────┐
│           CloudLens Dashboard (Frontend)             │
│                                                      │
│  KPI Cards   Trend Chart    Service Breakdown        │
│  Budgets     Cost Donut     Anomaly Feed             │
│  Optimizer   Forecast       Region Map               │
└─────────────────────────────────────────────────────┘

ALERT PIPELINE:
AWS Budgets → SNS Topic → Email / SMS / Slack
EventBridge (daily 08:00 UTC) → Lambda → Cost Report → SNS
CloudWatch Billing Alarms → SNS → Email
AWS Anomaly Detection → SNS → Immediate alert
```

---

## 🗂️ Project Structure

```
cost-dashboard/
├── dashboard/
│   └── index.html              # Full interactive dashboard (Chart.js)
│
├── backend/
│   └── server.js               # Node.js API — AWS Cost Explorer integration
│
├── infrastructure/
│   ├── terraform/
│   │   └── main.tf             # Budgets, SNS, IAM, CloudWatch, Anomaly Detection
│   └── lambda/
│       └── index.js            # Daily cost report email Lambda
│
└── README.md
```

---

## ✨ Dashboard Features

| Feature | Description |
|---|---|
| **KPI Cards** | MTD spend, forecast, daily avg, savings, waste detected |
| **Daily Trend Chart** | 30-day cost curve with average baseline |
| **Service Breakdown** | Cost by AWS service with MoM trend chips |
| **Cost Donut** | Visual % split across services |
| **Budget Meters** | 6 budgets with visual utilization and threshold markers |
| **Optimization Tips** | 8 ranked recommendations with estimated savings |
| **Anomaly Feed** | Recent AWS anomaly detection results |
| **Forecast** | 3-month ML-based cost projection |
| **Region Map** | Cost distribution across AWS regions |
| **MoM Bar Chart** | Month-over-month spend comparison |
| **CSV Export** | One-click cost data download |
| **Budget Alerts** | Real-time SNS → Email / SMS notifications |

---

## 🚀 Deployment Guide

### Prerequisites
- AWS Account + CLI configured
- Node.js 20+, Terraform 1.5+
- Domain / server for backend API

### Step 1 — IAM Setup (Terraform)

```bash
cd infrastructure/terraform

cat > terraform.tfvars <<EOF
aws_region     = "us-east-1"
account_id     = "123456789012"
alert_email    = "you@company.com"
alert_phone    = "+1XXXXXXXXXX"
monthly_budget = 12000
EOF

terraform init
terraform apply
```

This creates:
- IAM user `cloudlens-dashboard` with read-only Cost Explorer access
- AWS Budgets (total, EC2, RDS) with 80%/100% alerts
- SNS topic → email + SMS subscriptions
- CloudWatch billing alarms
- Cost Anomaly Detection monitor + subscription
- EventBridge rule → Lambda daily report

### Step 2 — Backend API

```bash
cd backend
npm install
```

Create `.env`:
```env
AWS_ACCESS_KEY_ID=<from terraform output cloudlens_access_key>
AWS_SECRET_ACCESS_KEY=<from terraform output cloudlens_secret_key>
AWS_ACCOUNT_ID=123456789012
AWS_REGION=us-east-1
SNS_ALERT_TOPIC_ARN=<from terraform output sns_topic_arn>
PORT=4000
```

```bash
npm start
```

### Step 3 — Dashboard

Open `dashboard/index.html` in a browser for demo mode (uses realistic mock data).

To connect to the live API, update `dashboard/index.html`:
```javascript
const API_BASE = 'https://your-api.company.com';
// Then replace DATA.* fetches with: await fetch(`${API_BASE}/api/costs/...`)
```

---

## 📊 AWS Cost Explorer API Calls Used

| API Call | Purpose |
|---|---|
| `GetCostAndUsage` | Daily costs, service breakdown, region split |
| `GetCostForecast` | Month-end and quarterly forecast |
| `GetAnomalies` | Detect unusual cost spikes |
| `GetRightsizingRecommendation` | EC2 downsizing opportunities |
| `GetSavingsPlansPurchaseRecommendation` | Compute Savings Plan suggestions |
| `DescribeBudgets` | Current budget utilization |

---

## 🔔 Alert Channels

| Trigger | Channel | Threshold |
|---|---|---|
| Total budget | Email + SMS | 80%, 100%, 110% forecasted |
| EC2 budget | Email | 80%, 100% |
| RDS budget | Email | 80% |
| Cost anomaly | Immediate SNS | >$100 impact |
| CloudWatch billing | Email | $9,600 (80%), $12,000 (100%) |
| Daily report | Email | Every morning 08:00 UTC |

---

## 💡 Optimization Tips Generated

1. **Reserved Instances** — Switch On-Demand EC2 to 1yr RI: ~38% savings
2. **Delete idle EBS** — Unattached volumes > 30 days
3. **S3 Intelligent-Tiering** — Auto-move cold objects
4. **Rightsizing** — CPU < 10% utilization over 14 days
5. **Savings Plans** — Commit hourly rate for compute flexibility
6. **Snapshot lifecycle** — Delete EBS snapshots > 90 days
7. **CloudFront cache tuning** — Improve cache hit rate
8. **Reserved Cache Nodes** — ElastiCache reserved pricing

---

## 👤 Author

Built as an internship cloud engineering project demonstrating:
- AWS Cost Explorer API integration
- Infrastructure-as-Code with Terraform
- Budget alerts and anomaly detection
- Data visualization with Chart.js

---

## 📄 License
MIT
