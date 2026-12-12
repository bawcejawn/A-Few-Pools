// A stand-in for GitHub's compare API, which bot/src/update.js asks how two commits relate. statuses maps
// "<from>...<head>" to 'ahead', 'behind', 'diverged' or 'not found' (GitHub answers HTTP 404). "main" stands for
// mainTip: comparing main with mainTip itself is 'identical'. Every URL asked for is pushed to .urls.
function fakeGitHub(statuses = {}, { mainTip = 'd'.repeat(40) } = {}) {
  const urls = [];
  const get = async url => {
    urls.push(url);
    const m = /^https:\/\/api\.github\.com\/repos\/bawcejawn\/A-Few-Pools\/compare\/(refs\/heads\/main|[0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(url);
    if (!m) throw new Error('unexpected ' + url);
    const from = m[1] === 'refs/heads/main' ? mainTip : m[1], head = m[2];
    const st = from === head ? 'identical' : statuses[`${from}...${head}`];
    if (st === undefined) throw new Error('unexpected compare ' + from + '...' + head);
    if (st === 'not found') { const e = new Error('download failed: HTTP 404'); e.status = 404; throw e; }
    return Buffer.from(JSON.stringify({ status: st }));
  };
  get.urls = urls;
  return get;
}
module.exports = { fakeGitHub };
