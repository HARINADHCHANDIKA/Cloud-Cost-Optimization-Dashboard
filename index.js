/**
 * CloudLens Daily Cost Report Lambda
 * Triggered daily at 08:00 UTC by EventBridge
 * Fetches yesterday's costs and sends a summary to SNS
 */

const {
  CostExplorerClient,
  GetCostAndUsageCommand,
  GetCostForecastCommand,
} = require('@aws-sdk/client-cost-explorer');
const { SNSClient, PublishCommand } = require('@aws-sdk/client-sns');

const ce  = new CostExplorerClient({ region: 'us-east-1' });
const sns = new SNSClient({ region: process.env.AWS_REGION });

function toDate(d) { return d.toISOString().slice(0, 10); }
function fmt(n)    { return parseFloat(n).toFixed(2); }

exports.handler = async () => {
  const today     = new Date();
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const monthEnd   = new Date(today.getFullYear(), today.getMonth() + 1, 0);

  const [dailyRes, mtdRes, forecastRes] = await Promise.all([
    // Yesterday's cost by service
    ce.send(new GetCostAndUsageCommand({
      TimePeriod:  { Start: toDate(yesterday), End: toDate(today) },
      Granularity: 'DAILY',
      Metrics:     ['UnblendedCost'],
      GroupBy:     [{ Type: 'DIMENSION', Key: 'SERVICE' }],
    })),
    // MTD total
    ce.send(new GetCostAndUsageCommand({
      TimePeriod:  { Start: toDate(monthStart), End: toDate(today) },
      Granularity: 'MONTHLY',
      Metrics:     ['UnblendedCost'],
    })),
    // EOM forecast
    ce.send(new GetCostForecastCommand({
      TimePeriod:  { Start: toDate(today), End: toDate(monthEnd) },
      Granularity: 'MONTHLY',
      Metric:      'UNBLENDED_COST',
    })),
  ]);

  const yesterdayCost = dailyRes.ResultsByTime[0]?.Groups?.reduce(
    (s, g) => s + parseFloat(g.Metrics.UnblendedCost.Amount), 0
  ) || 0;

  const topServices = (dailyRes.ResultsByTime[0]?.Groups || [])
    .map(g => ({ service: g.Keys[0], cost: parseFloat(g.Metrics.UnblendedCost.Amount) }))
    .sort((a,b) => b.cost - a.cost)
    .slice(0, 5);

  const mtdTotal   = parseFloat(mtdRes.ResultsByTime[0]?.Total?.UnblendedCost?.Amount || 0);
  const forecast   = parseFloat(forecastRes.Total?.Amount || 0) + mtdTotal;
  const budget     = parseFloat(process.env.MONTHLY_BUDGET || 12000);
  const pctOfBudget= (mtdTotal / budget * 100).toFixed(1);
  const overUnder  = forecast > budget ? `⚠ OVER budget by $${fmt(forecast - budget)}` : `✓ Under budget by $${fmt(budget - forecast)}`;

  const serviceLines = topServices.map(
    s => `  • ${s.service.padEnd(45)} $${fmt(s.cost)}`
  ).join('\n');

  const message = `
╔══════════════════════════════════════════════╗
  CloudLens Daily Cost Report
  ${toDate(yesterday)} — Account ${process.env.ACCOUNT_ID}
╚══════════════════════════════════════════════╝

Yesterday's Total:     $${fmt(yesterdayCost)}
Month-to-Date Total:   $${fmt(mtdTotal)}  (${pctOfBudget}% of $${budget} budget)
Forecasted EOM Spend:  $${fmt(forecast)}
Status: ${overUnder}

─── Top Services Yesterday ───
${serviceLines}

─── Action Items ───
${mtdTotal / budget > 0.8 ? '⚠ You have used >80% of your monthly budget.\n   Review optimization recommendations immediately.' : '✓ Spend is within normal range.'}
${forecast > budget ? '🔴 Forecast exceeds budget. Consider rightsizing idle EC2 instances.' : ''}

View full dashboard: https://dashboard.yourcompany.com/cloudlens
Manage alerts: AWS Console > Budgets
`.trim();

  await sns.send(new PublishCommand({
    TopicArn: process.env.SNS_TOPIC_ARN,
    Subject:  `[CloudLens] Daily Cost Report — $${fmt(yesterdayCost)} yesterday · ${pctOfBudget}% of budget used`,
    Message:  message,
  }));

  return { statusCode: 200, body: 'Report sent', yesterdayCost, mtdTotal, forecast };
};
