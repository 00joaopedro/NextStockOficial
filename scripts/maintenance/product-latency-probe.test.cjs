const {test}=require('node:test');
const assert=require('node:assert/strict');
const {configuration}=require('./product-latency-probe.cjs');
test('mirrors runtime transaction-pool settings and exports no connection secrets',()=>{
 const result=configuration('postgresql://synthetic:private@db.example.test:6543/testdb?connection_limit=10');
 assert.equal(result.url.searchParams.get('connection_limit'),'1');
 assert.equal(result.url.searchParams.get('pgbouncer'),'true');
 assert.equal(result.url.searchParams.get('sslmode'),'require');
 assert.equal(result.summary.configuredClientLimit,'1');
 assert.doesNotMatch(JSON.stringify(result.summary),/synthetic|private|example|testdb/);
 assert.equal(configuration(result.url, '4').summary.configuredClientLimit,'4');
 assert.equal(configuration(result.url, '-2').summary.configuredClientLimit,'1');
});
test('preserves explicitly configured direct database settings',()=>{
 const result=configuration('postgresql://test:test@localhost:5432/test?connection_limit=3','8');
 assert.equal(result.summary.transactionPooler,false);
 assert.equal(result.summary.configuredClientLimit,'3');
 assert.equal(result.url.searchParams.get('pgbouncer'),null);
});
