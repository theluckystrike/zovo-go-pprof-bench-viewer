'use strict';
module.exports = {
  prefix: 'zovoGoPprofBench',
  triesKey: 'zovoGoPprofBench.proTrial',
  slot: '#protools',
  tools: [
    { id: 'auditGoPprofBench', title: 'Audit Go pprof or benchmark', command: 'zovoGoPprofBench.auditGoPprofBench' },
    { id: 'diffGoPprofBench', title: 'Compare two Go profiles', command: 'zovoGoPprofBench.diffGoPprofBench' },
    { id: 'exportGoPprofBenchInventory', title: 'Export Go profile report', command: 'zovoGoPprofBench.exportGoPprofBenchInventory' },
  ],
};
