// The burst's defaults (scenario 12): the cadence workload at the fast cadence with
// 40% of the actions stock writes, 70% of the all-warehouse accounts' writes on the
// first (hot) warehouse and a fifth of that warehouse's adjusts on one hot item.
// Imported before lib/workload.js, which reads these variables when it loads; a
// variable the caller set keeps its value.
const DEFAULTS = {
  LOADTEST_CADENCE_S: '10',
  LOADTEST_STOCK_WRITE_SHARE: '0.4',
  LOADTEST_HOT_WAREHOUSE_SHARE: '0.7',
  LOADTEST_HOT_ITEM_SHARE: '0.2',
};
for (const [name, value] of Object.entries(DEFAULTS)) {
  if (__ENV[name] === undefined || __ENV[name] === '') __ENV[name] = value;
}
