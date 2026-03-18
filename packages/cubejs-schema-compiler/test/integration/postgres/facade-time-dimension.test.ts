import { PostgresQuery } from '../../../src/adapter/PostgresQuery';
import { prepareJsCompiler } from '../../unit/PrepareCompiler';

describe('Facade Time Dimension', () => {
  jest.setTimeout(200000);

  const { compiler, joinGraph, cubeEvaluator } = prepareJsCompiler(`
cube(\`leads\`, {
  sql: \`
    SELECT 1 AS id, '2024-01-01'::timestamp AS created_at, '2024-01-02'::timestamp AS closed_at UNION ALL
    SELECT 2 AS id, '2024-01-05'::timestamp AS created_at, '2024-01-10'::timestamp AS closed_at UNION ALL
    SELECT 3 AS id, '2024-01-15'::timestamp AS created_at, '2024-01-20'::timestamp AS closed_at
  \`,

  dimensions: {
    id: {
      sql: \`id\`,
      type: \`number\`,
      primaryKey: true,
    },
    date: {
      type: 'time',
      sql: \`created_at\`,
      facade: true
    },
    createdAt: {
      type: 'time',
      sql: \`created_at\`
    },
    closedAt: {
      type: 'time',
      sql: \`closed_at\`
    },
  },

  measures: {
    newLeads: {
      type: 'count'
    },
    closedDeals: {
      type: 'count',
      primaryTimeDimension: (CUBE) => CUBE.closedAt
    },
  },
});
  `);

  it('single measure with primaryTimeDimension - should rewrite facade to correct dimension', async () => {
    const query = new PostgresQuery(
      { joinGraph, cubeEvaluator, compiler, metaTransformer: compiler.metaTransformer },
      {
        measures: ['leads.closedDeals'],
        timeDimensions: [
          {
            dimension: 'leads.date',
            granularity: 'month',
            dateRange: ['2024-01-01', '2024-12-31'],
          }
        ],
        timezone: 'UTC'
      }
    );

    const sql = query.buildSqlString();
    // Should use closed_at instead of created_at for grouping and filtering
    expect(sql).toContain('closed_at');
    expect(sql).not.toContain('"leads"."created_at"');
  });

  it('facade dimension without primaryTimeDimension declaration - should use facade sql', async () => {
    const query = new PostgresQuery(
      { joinGraph, cubeEvaluator, compiler, metaTransformer: compiler.metaTransformer },
      {
        measures: ['leads.newLeads'],
        timeDimensions: [
          {
            dimension: 'leads.date',
            granularity: 'month',
            dateRange: ['2024-01-01', '2024-12-31'],
          }
        ],
        timezone: 'UTC'
      }
    );

    const sql = query.buildSqlString();
    // Should use created_at (the facade's sql)
    expect(sql).toContain('created_at');
  });

  it('facade dimension in multi-measure query where all measures have same primaryTimeDimension', async () => {
    const { compiler: compiler2, joinGraph: joinGraph2, cubeEvaluator: cubeEvaluator2 } = prepareJsCompiler(`
cube(\`sales\`, {
  sql: \`SELECT 1 AS id, '2024-01-01'::timestamp AS order_date, '2024-01-02'::timestamp AS shipped_date\`,

  dimensions: {
    id: {
      sql: \`id\`,
      type: \`number\`,
      primaryKey: true,
    },
    date: {
      type: 'time',
      sql: \`order_date\`,
      facade: true
    },
  },

  measures: {
    count: {
      type: 'count',
      primaryTimeDimension: (CUBE) => CUBE.date
    },
    amount: {
      type: 'count',
      primaryTimeDimension: (CUBE) => CUBE.date
    },
  },
});
    `);

    const query = new PostgresQuery(
      { joinGraph: joinGraph2, cubeEvaluator: cubeEvaluator2, compiler: compiler2, metaTransformer: compiler2.metaTransformer },
      {
        measures: ['sales.count', 'sales.amount'],
        timeDimensions: [
          {
            dimension: 'sales.date',
            granularity: 'month',
            dateRange: ['2024-01-01', '2024-12-31'],
          }
        ],
        timezone: 'UTC'
      }
    );

    const sql = query.buildSqlString();
    // Both measures use the same primary time dimension, so rewrite should happen
    expect(sql).toContain('order_date');
  });

  it('meta output includes facade and primaryTimeDimension fields', async () => {
    const meta = compiler.metaTransformer.getColumnDefinitions({
      cubes: ['leads']
    });

    const leadsCube = meta.find((c: any) => c.name === 'leads');
    expect(leadsCube).toBeDefined();

    // Check that facade is exposed in dimension meta
    const dateDimension = leadsCube.dimensions.find((d: any) => d.name === 'leads.date');
    expect(dateDimension).toBeDefined();
    expect(dateDimension.facade).toBe(true);

    // Check that primaryTimeDimension is exposed in measure meta
    const closedDealsMeasure = leadsCube.measures.find((m: any) => m.name === 'leads.closedDeals');
    expect(closedDealsMeasure).toBeDefined();
    expect(closedDealsMeasure.primaryTimeDimension).toBe('leads.closedAt');

    // newLeads should not have primaryTimeDimension set
    const newLeadsMeasure = leadsCube.measures.find((m: any) => m.name === 'leads.newLeads');
    expect(newLeadsMeasure).toBeDefined();
    expect(newLeadsMeasure.primaryTimeDimension).toBeUndefined();
  });
});
