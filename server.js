/**
 * CloudLens — AWS Cost Explorer API Integration
 * Fetches real cost data, detects anomalies, generates optimization tips
 * Node.js + Express backend that feeds the dashboard
 */

const express = require('express');
const cors    = require('cors');
const cron    = require('node-cron');
const {
  CostExplorerClient,
  GetCostAndUsageCommand,
  GetCostForecastCommand,
  GetDimensionValuesCommand,
  GetAnomaliesCommand,
  GetRightsizingRecommendationCommand,
  GetSavingsPlansPurchaseRecommendationCommand,
} = require('@aws-sdk/client-cost-explorer');
const {
  BudgetsClient,
  DescribeBudgetsCommand,
  DescribeBudgetActionsForAccountCommand,
} = require('@aws-sdk/client-budgets');
const {
  SNSClient,
  PublishCommand,
} = require('@aws-sdk/client-sns');

require('dotenv').config();

const app  = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

// ── AWS Clients ────────────────────────────────────────────
const ceClient = new CostExplorerClient({
  region: 'us-east-1',                  // Cost Explorer is only in us-east-1
  credentials: {
    accessKeyId:     process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    sessionToken:    process.env.AWS_SESSION_TOKEN,   // if using assumed role
  },
});

const budgetsClient = new BudgetsClient({ region: 'us-east-1' });
const snsClient     = new SNSClient({ region: process.env.AWS_REGION || 'us-east-1' });

const ACCOUNT_ID = process.env.AWS_ACCOUNT_ID;
const SNS_TOPIC  = process.env.SNS_ALERT_TOPIC_ARN;

// ── In-memory cache (replace with Redis in production) ─────
const cache = new Map();
const CACHE_TTL = 15 * 60 * 1000; // 15 minutes

function getCached(key) {
  const entry = cache.get(key);
  if (entry && Date.now() - entry.ts < CACHE_TTL) return entry.data;
  return null;
}
function setCached(key, data) { cache.set(key, { data, ts: Date.now() }); }

// ── Date helpers ───────────────────────────────────────────
function toISODate(d) { return d.toISOString().slice(0, 10); }
function daysAgo(n)   { const d = new Date(); d.setDate(d.getDate() - n); return d; }
function monthStart() { const d = new Date(); d.setDate(1); return d; }

// ══════════════════════════════════════════════════════════════
// ROUTES
// ══════════════════════════════════════════════════════════════

/**
 * GET /api/costs/summary
 * MTD total, daily average, forecast, savings vs last month
 */
app.get('/api/costs/summary', async (req, res) => {
  const cacheKey = 'summary';
  const cached = getCached(cacheKey);
  if (cached) return res.json(cached);

  try {
    const now    = new Date();
    const mStart = toISODate(monthStart());
    const today  = toISODate(now);
    const lmStart = (() => { const d = new Date(now); d.setMonth(d.getMonth()-1); d.setDate(1); return toISODate(d); })();
    const lmEnd   = (() => { const d = new Date(now); d.setDate(0); return toISODate(d); })();

    // MTD spend
    const [mtdRes, lastMonthRes, forecastRes] = await Promise.all([
      ceClient.send(new GetCostAndUsageCommand({
        TimePeriod:  { Start: mStart, End: today },
        Granularity: 'MONTHLY',
        Metrics:     ['UnblendedCost'],
      })),
      ceClient.send(new GetCostAndUsageCommand({
        TimePeriod:  { Start: lmStart, End: lmEnd },
        Granularity: 'MONTHLY',
        Metrics:     ['UnblendedCost'],
      })),
      ceClient.send(new GetCostForecastCommand({
        TimePeriod:  { Start: today, End: toISODate(new Date(now.getFullYear(), now.getMonth()+1, 0)) },
        Granularity: 'MONTHLY',
        Metric:      'UNBLENDED_COST',
      })),
    ]);

    const mtd        = parseFloat(mtdRes.ResultsByTime[0]?.Total?.UnblendedCost?.Amount || 0);
    const lastMonth  = parseFloat(lastMonthRes.ResultsByTime[0]?.Total?.UnblendedCost?.Amount || 0);
    const forecastAmt= parseFloat(forecastRes.Total?.Amount || 0);
    const daysInMonth= new Date(now.getFullYear(), now.getMonth()+1, 0).getDate();
    const daysPassed = now.getDate();
    const dailyAvg   = mtd / daysPassed;
    const momChange  = lastMonth > 0 ? ((mtd - lastMonth) / lastMonth * 100).toFixed(1) : 0;

    const result = {
      mtd:         Math.round(mtd),
      lastMonth:   Math.round(lastMonth),
      forecast:    Math.round(forecastAmt + mtd),
      dailyAvg:    Math.round(dailyAvg),
      momChangePct: parseFloat(momChange),
      daysRemaining: daysInMonth - daysPassed,
    };

    setCached(cacheKey, result);
    res.json(result);
  } catch (err) {
    console.error('summary error', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/costs/daily?days=30
 * Daily cost breakdown for trend chart
 */
app.get('/api/costs/daily', async (req, res) => {
  const days = parseInt(req.query.days || '30');
  const cacheKey = `daily:${days}`;
  const cached = getCached(cacheKey);
  if (cached) return res.json(cached);

  try {
    const res_ = await ceClient.send(new GetCostAndUsageCommand({
      TimePeriod:  { Start: toISODate(daysAgo(days)), End: toISODate(new Date()) },
      Granularity: 'DAILY',
      Metrics:     ['UnblendedCost'],
    }));

    const data = res_.ResultsByTime.map(r => ({
      date:  r.TimePeriod.Start,
      cost:  parseFloat(r.Total.UnblendedCost.Amount),
    }));

    setCached(cacheKey, data);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/costs/services?start=YYYY-MM-DD&end=YYYY-MM-DD
 * Cost grouped by AWS service
 */
app.get('/api/costs/services', async (req, res) => {
  const start = req.query.start || toISODate(monthStart());
  const end   = req.query.end   || toISODate(new Date());
  const cacheKey = `services:${start}:${end}`;
  const cached = getCached(cacheKey);
  if (cached) return res.json(cached);

  try {
    const res_ = await ceClient.send(new GetCostAndUsageCommand({
      TimePeriod:  { Start: start, End: end },
      Granularity: 'MONTHLY',
      Metrics:     ['UnblendedCost'],
      GroupBy:     [{ Type: 'DIMENSION', Key: 'SERVICE' }],
    }));

    const total = res_.ResultsByTime[0]?.Groups?.reduce(
      (s, g) => s + parseFloat(g.Metrics.UnblendedCost.Amount), 0
    ) || 1;

    const services = (res_.ResultsByTime[0]?.Groups || [])
      .map(g => ({
        service: g.Keys[0],
        cost:    Math.round(parseFloat(g.Metrics.UnblendedCost.Amount)),
        pct:     Math.round(parseFloat(g.Metrics.UnblendedCost.Amount) / total * 100),
      }))
      .filter(s => s.cost > 0)
      .sort((a, b) => b.cost - a.cost);

    setCached(cacheKey, services);
    res.json(services);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/costs/by-region
 */
app.get('/api/costs/by-region', async (req, res) => {
  const cacheKey = 'by-region';
  const cached = getCached(cacheKey);
  if (cached) return res.json(cached);

  try {
    const res_ = await ceClient.send(new GetCostAndUsageCommand({
      TimePeriod:  { Start: toISODate(monthStart()), End: toISODate(new Date()) },
      Granularity: 'MONTHLY',
      Metrics:     ['UnblendedCost'],
      GroupBy:     [{ Type: 'DIMENSION', Key: 'REGION' }],
    }));

    const data = (res_.ResultsByTime[0]?.Groups || [])
      .map(g => ({ region: g.Keys[0], cost: Math.round(parseFloat(g.Metrics.UnblendedCost.Amount)) }))
      .sort((a,b) => b.cost - a.cost);

    setCached(cacheKey, data);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/costs/forecast
 */
app.get('/api/costs/forecast', async (req, res) => {
  try {
    const today    = toISODate(new Date());
    const eom      = toISODate(new Date(new Date().getFullYear(), new Date().getMonth()+1, 0));
    const next3m   = toISODate(new Date(new Date().setMonth(new Date().getMonth()+3)));

    const res_ = await ceClient.send(new GetCostForecastCommand({
      TimePeriod:  { Start: today, End: next3m },
      Granularity: 'MONTHLY',
      Metric:      'UNBLENDED_COST',
    }));

    const months = (res_.ForecastResultsByTime || []).map(m => ({
      period: m.TimePeriod.Start,
      mean:   Math.round(parseFloat(m.MeanValue || 0)),
      lower:  Math.round(parseFloat(m.PredictionIntervalLowerBound || 0)),
      upper:  Math.round(parseFloat(m.PredictionIntervalUpperBound || 0)),
    }));

    res.json({ total: Math.round(parseFloat(res_.Total?.Amount||0)), months });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/anomalies
 * AWS Cost Anomaly Detection results
 */
app.get('/api/anomalies', async (req, res) => {
  const cacheKey = 'anomalies';
  const cached = getCached(cacheKey);
  if (cached) return res.json(cached);

  try {
    const res_ = await ceClient.send(new GetAnomaliesCommand({
      DateInterval: { StartDate: toISODate(daysAgo(30)), EndDate: toISODate(new Date()) },
      TotalImpact:  { NumericOperator: 'GREATER_THAN', StartValue: 50 },
    }));

    const anomalies = (res_.Anomalies || []).map(a => ({
      id:          a.AnomalyId,
      service:     a.AnomalyDetails?.Service || 'Unknown',
      startDate:   a.AnomalyStartDate,
      endDate:     a.AnomalyEndDate,
      maxImpact:   parseFloat(a.Impact?.MaxImpact || 0).toFixed(2),
      totalImpact: parseFloat(a.Impact?.TotalImpact || 0).toFixed(2),
      status:      a.AnomalyScore?.MaxScore > 0.9 ? 'HIGH' : 'MEDIUM',
    }));

    setCached(cacheKey, anomalies);
    res.json(anomalies);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/budgets
 * Current budgets and their utilization
 */
app.get('/api/budgets', async (req, res) => {
  const cacheKey = 'budgets';
  const cached = getCached(cacheKey);
  if (cached) return res.json(cached);

  try {
    const res_ = await budgetsClient.send(new DescribeBudgetsCommand({
      AccountId: ACCOUNT_ID,
    }));

    const budgets = (res_.Budgets || []).map(b => ({
      name:         b.BudgetName,
      type:         b.BudgetType,
      limit:        parseFloat(b.BudgetLimit?.Amount || 0),
      actualSpend:  parseFloat(b.CalculatedSpend?.ActualSpend?.Amount || 0),
      forecastedSpend: parseFloat(b.CalculatedSpend?.ForecastedSpend?.Amount || 0),
      currency:     b.BudgetLimit?.Unit || 'USD',
      pctUsed:      Math.round(parseFloat(b.CalculatedSpend?.ActualSpend?.Amount||0)
                               / parseFloat(b.BudgetLimit?.Amount||1) * 100),
    }));

    setCached(cacheKey, budgets);
    res.json(budgets);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/recommendations/rightsizing
 * EC2 rightsizing recommendations from Cost Explorer
 */
app.get('/api/recommendations/rightsizing', async (req, res) => {
  const cacheKey = 'rightsizing';
  const cached = getCached(cacheKey);
  if (cached) return res.json(cached);

  try {
    const res_ = await ceClient.send(new GetRightsizingRecommendationCommand({
      Service: 'AmazonEC2',
      Configuration: { RecommendationTarget: 'SAME_INSTANCE_FAMILY', BenefitsConsidered: true },
    }));

    const recs = (res_.RightsizingRecommendations || []).map(r => {
      const curr = r.CurrentInstance;
      const mod  = r.ModifyRecommendationDetail;
      return {
        instanceId:    curr?.ResourceId,
        instanceType:  curr?.ResourceDetails?.EC2ResourceDetails?.InstanceType,
        region:        curr?.ResourceDetails?.EC2ResourceDetails?.Region,
        currentCost:   parseFloat(curr?.MonthlyCost || 0).toFixed(2),
        targetType:    mod?.TargetInstances?.[0]?.ResourceDetails?.EC2ResourceDetails?.InstanceType,
        estimatedSaving: parseFloat(mod?.TargetInstances?.[0]?.EstimatedMonthlySavings?.Value || 0).toFixed(2),
        utilizationCPU: curr?.UtilizationMetrics?.find(m=>m.Key==='CPU')?.MaxValue,
        utilizationMEM: curr?.UtilizationMetrics?.find(m=>m.Key==='MEMORY')?.MaxValue,
      };
    });

    const summary = {
      totalRecs: recs.length,
      totalSavings: recs.reduce((s,r) => s + parseFloat(r.estimatedSaving), 0).toFixed(2),
      recommendations: recs,
    };

    setCached(cacheKey, summary);
    res.json(summary);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/recommendations/savings-plans
 */
app.get('/api/recommendations/savings-plans', async (req, res) => {
  try {
    const res_ = await ceClient.send(new GetSavingsPlansPurchaseRecommendationCommand({
      SavingsPlansType:    'COMPUTE_SP',
      TermInYears:         'ONE_YEAR',
      PaymentOption:       'NO_UPFRONT',
      LookbackPeriodInDays:'THIRTY_DAYS',
    }));

    const summary = res_.SavingsPlansPurchaseRecommendationSummary;
    res.json({
      estimatedMonthlySavings:   parseFloat(summary?.EstimatedMonthlySavingsAmount || 0).toFixed(2),
      currentOnDemandSpend:      parseFloat(summary?.CurrentOnDemandSpend || 0).toFixed(2),
      estimatedSavingsRate:      parseFloat(summary?.EstimatedSavingsRate || 0).toFixed(1),
      recommendedHourlyCommit:   parseFloat(summary?.HourlyCommitmentToPurchase || 0).toFixed(2),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/alerts/test
 * Manually trigger a budget alert via SNS
 */
app.post('/api/alerts/test', async (req, res) => {
  const { budgetName, threshold, currentSpend, limit } = req.body;
  try {
    await snsClient.send(new PublishCommand({
      TopicArn: SNS_TOPIC,
      Subject:  `[CloudLens] Budget Alert: ${budgetName}`,
      Message:  JSON.stringify({
        alert:        'BUDGET_THRESHOLD',
        budgetName,
        threshold:    `${threshold}%`,
        currentSpend: `$${currentSpend}`,
        limit:        `$${limit}`,
        account:      ACCOUNT_ID,
        timestamp:    new Date().toISOString(),
        message:      `Budget "${budgetName}" has reached ${threshold}% utilization ($${currentSpend} of $${limit}).`,
        action:       'Review cost optimization recommendations at your CloudLens dashboard.',
      }, null, 2),
    }));
    res.json({ sent: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/health
 */
app.get('/api/health', (req, res) => res.json({ status:'ok', ts: new Date().toISOString() }));

// ── Scheduled refresh: every 15 min during business hours ──
cron.schedule('*/15 8-20 * * 1-5', async () => {
  console.log('[cron] Refreshing cost data...');
  cache.clear();
  // In production: emit WebSocket event to push to connected dashboards
});

// ── Budget breach check: every hour ───────────────────────
cron.schedule('0 * * * *', async () => {
  try {
    const res_ = await budgetsClient.send(new DescribeBudgetsCommand({ AccountId: ACCOUNT_ID }));
    for (const b of (res_.Budgets || [])) {
      const pct = parseFloat(b.CalculatedSpend?.ActualSpend?.Amount||0)
                  / parseFloat(b.BudgetLimit?.Amount||1) * 100;
      if (pct >= 80) {
        console.warn(`[alert] Budget "${b.BudgetName}" at ${pct.toFixed(0)}%`);
        // Trigger SNS notification
        await snsClient.send(new PublishCommand({
          TopicArn: SNS_TOPIC,
          Subject:  `[CloudLens] Budget Warning: ${b.BudgetName}`,
          Message:  `Budget "${b.BudgetName}" is at ${pct.toFixed(1)}% of limit.`,
        })).catch(e => console.error('SNS error', e));
      }
    }
  } catch (e) { console.error('[budget check] error', e.message); }
});

app.listen(PORT, () => console.log(`CloudLens API running on port ${PORT}`));
module.exports = app;
