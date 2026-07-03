// Calibration check for the bathroom-fitting pricing engine.
// Run: node test-quote.mjs   (exits non-zero if any scenario drifts out of band)
//
// The envelopes below are the published 2026 UK market ranges (Checkatrade,
// MyBuilder, BestBuilders, Bathroom Mountain, renovationcosts.co.uk). They
// guard against accidental drift from market when the MODEL numbers are edited.
import { buildQuote, regionMultiplier } from './api/faq-agent.js';

const fmt = (n) => '£' + Math.round(n).toLocaleString('en-GB');

const cases = [
    // --- FULL REFIT ---
    { name: 'FULLREFIT budget refresh, small room, shower only',
      sel: { projectType: 'fullrefit', property: 'domestic', roomsize: 'small', suite: 'showeronly', tier: 'budget' },
      total: [2500, 4000] },
    { name: 'FULLREFIT mid-range family bathroom, medium room, bath+shower',
      sel: { projectType: 'fullrefit', property: 'domestic', roomsize: 'medium', suite: 'bathshower', tier: 'mid' },
      total: [4500, 9000] },
    { name: 'FULLREFIT commercial washroom, medium room, mid',
      sel: { projectType: 'fullrefit', property: 'commercial', roomsize: 'medium', suite: 'showeronly', tier: 'mid' },
      total: [3000, 7000] },
    { name: 'FULLREFIT refined (upstairs + moved fixtures + new electrics)',
      sel: { projectType: 'fullrefit', property: 'domestic', roomsize: 'medium', suite: 'bathshower', tier: 'mid',
             floor: 'upper', piperun: 'long', electrics: 'new' },
      total: [6500, 10500] },
    { name: 'FULLREFIT all "not sure" defaults',
      sel: { projectType: 'fullrefit', property: 'not_sure', roomsize: 'not_sure', suite: 'not_sure', tier: 'not_sure' },
      total: [4500, 9000] },
    // --- ENSUITE ---
    { name: 'ENSUITE budget, small',
      sel: { projectType: 'ensuite', property: 'domestic', roomsize: 'small', tier: 'budget' },
      total: [2500, 4500] },
    { name: 'ENSUITE mid, medium',
      sel: { projectType: 'ensuite', property: 'domestic', roomsize: 'medium', tier: 'mid' },
      total: [4000, 8500] },
    // --- WETROOM ---
    { name: 'WETROOM premium, large',
      sel: { projectType: 'wetroom', property: 'domestic', roomsize: 'large', tier: 'premium' },
      total: [12000, 25000] },
    // --- REPAIR ---
    { name: 'REPAIR leaking',
      sel: { projectType: 'repair', property: 'domestic', issue: 'leaking' },
      total: [150, 500] },
    { name: 'REPAIR blocked drain',
      sel: { projectType: 'repair', property: 'domestic', issue: 'blocked' },
      total: [120, 450] },
];

let failures = 0;

// We check that the engine's headline range OVERLAPS the published market band
// (low <= market.high and high >= market.low) - the estimate should sit inside
// the real-world envelope, not exactly match a single point.
for (const c of cases) {
    const q = buildQuote(c.sel);
    console.log(`\n# ${c.name}`);
    for (const it of q.items) console.log(`   ${it.label.padEnd(60)} ${(fmt(it.low) + ' - ' + fmt(it.high)).padStart(20)}`);
    console.log(`   ${'RANGE'.padEnd(60)} ${(fmt(q.low) + ' - ' + fmt(q.high)).padStart(20)}`);

    const overlaps = q.low <= c.total[1] && q.high >= c.total[0];
    if (!overlaps) { failures++; console.log(`   x OUT OF MARKET BAND: expect to overlap ${fmt(c.total[0])}-${fmt(c.total[1])}`); }
    else console.log(`   ok within market band (${fmt(c.total[0])}-${fmt(c.total[1])})`);
}

// Region sanity: London postcode must be dearer than the Northampton baseline.
const nn = buildQuote({ projectType: 'fullrefit', property: 'domestic', roomsize: 'medium', suite: 'bathshower', tier: 'mid', postcode: 'NN1 1AA' });
const ldn = buildQuote({ projectType: 'fullrefit', property: 'domestic', roomsize: 'medium', suite: 'bathshower', tier: 'mid', postcode: 'SW1A 1AA' });
console.log(`\n# Region index: NN1 ${fmt(nn.total)} vs SW1A ${fmt(ldn.total)} (x${regionMultiplier('SW1A 1AA')})`);
if (!(ldn.total > nn.total)) { failures++; console.log('   x London should cost more than the Northampton baseline'); }
else console.log('   ok London dearer than Northampton');

console.log(`\n${failures === 0 ? 'OK - every scenario within market band' : `FAIL - ${failures} drift(s)`}`);
process.exit(failures === 0 ? 0 : 1);
