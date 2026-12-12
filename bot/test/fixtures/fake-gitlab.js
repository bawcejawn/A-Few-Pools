// A stand-in for the two GitLab API answers bot/src/update.js asks for (newest commit of main, merge base of two
// commits). statuses maps "<from>...<head>" to how head relates to from: 'ahead', 'behind', 'diverged' or
// 'not found' (GitLab answers HTTP 400 "Could not find ref"). mainTip is the commit GitLab names as main's newest.
// Every URL asked for is pushed to .urls.
const MB_OTHER = 'e'.repeat(40);
function fakeGitLab(statuses = {}, { mainTip = 'd'.repeat(40) } = {}) {
  const urls = [];
  const get = async url => {
    urls.push(url);
    if (/\/repository\/branches\/main$/.test(url)) return Buffer.from(JSON.stringify({ name: 'main', commit: { id: mainTip } }));
    const m = /\/repository\/merge_base\?refs%5B%5D=([0-9a-f]{40})&refs%5B%5D=([0-9a-f]{40})$/.exec(url);
    if (!m) throw new Error('unexpected ' + url);
    const [, from, head] = m, st = statuses[`${from}...${head}`];
    if (st === undefined) throw new Error('unexpected compare ' + from + '...' + head);
    if (st === 'not found') { const e = new Error('download failed: HTTP 400'); e.status = 400; throw e; }
    const id = st === 'ahead' ? from : st === 'behind' ? head : MB_OTHER;
    return Buffer.from(JSON.stringify({ id }));
  };
  get.urls = urls;
  return get;
}
module.exports = { fakeGitLab };
