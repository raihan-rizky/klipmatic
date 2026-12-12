import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative, isAbsolute } from 'node:path';

async function identity(pid) {
  try {
    const text = await readFile(`/proc/${pid}/stat`, 'utf8');
    const fields = text.slice(text.lastIndexOf(')') + 2).trim().split(/\s+/);
    return { pid, state: fields[0], group: Number(fields[2]), session: Number(fields[3]), started: fields[19] };
  } catch { return null; }
}

function argument(argv, name) {
  const inline = argv.find(value => value.startsWith(name + '='));
  if (inline) return inline.slice(name.length + 1);
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

/** Capture only process groups identified by the exact owned browser profile. */
export async function captureBrowserGroups(profileDir, executablePath) {
  if (process.platform !== 'linux' || !profileDir || !executablePath) return [];
  const records = (await Promise.all((await readdir('/proc')).filter(name => /^\d+$/.test(name)).map(async name => {
    const item = await identity(Number(name));
    if (!item || ['Z', 'X'].includes(item.state)) return null;
    const argv = await readFile(`/proc/${name}/cmdline`, 'utf8').then(s => s.split('\0'), () => []);
    const verified = await identity(Number(name));
    if (!verified || verified.started !== item.started || verified.group !== item.group
      || verified.session !== item.session) return null;
    return { ...item, argv };
  }))).filter(Boolean);
  const owned = records.filter(item => {
    if (item.argv[0] === executablePath && argument(item.argv, '--user-data-dir') === profileDir) return true;
    if (item.argv[0] !== join(dirname(executablePath), 'chrome_crashpad_handler')) return false;
    const database = argument(item.argv, '--database');
    if (!database || !isAbsolute(database)) return false;
    const below = relative(profileDir, database);
    return below && !isAbsolute(below) && below !== '..' && !below.startsWith('../');
  });
  const groups = new Map();
  for (const item of owned) {
    if (!Number.isSafeInteger(item.group) || item.group < 2) throw new Error('BROWSER_CLEANUP');
    const key = `${item.group}:${item.session}`;
    if (!groups.has(key)) groups.set(key, { group: item.group, session: item.session,
      members: records.filter(record => record.group === item.group && record.session === item.session)
        .map(({ pid, group, session, started }) => ({ pid, group, session, started })) });
  }
  return [...groups.values()];
}

async function stillOwned(group) {
  for (const member of group.members) {
    const current = await identity(member.pid);
    if (current && !['Z', 'X'].includes(current.state) && current.started === member.started
      && current.group === group.group && current.session === group.session) return true;
  }
  return false;
}

async function signalGroups(groups, signal) {
  for (const group of groups) {
    // Never signal a saved PID/group after its recorded process identity is gone.
    if (!await stillOwned(group)) continue;
    try { process.kill(-group.group, signal); }
    catch (error) { if (error.code !== 'ESRCH') throw new Error('BROWSER_CLEANUP'); }
  }
}

async function waitForGroups(groups, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (!(await Promise.all(groups.map(stillOwned))).some(Boolean)) return true;
    await new Promise(resolve => setTimeout(resolve, 40));
  } while (Date.now() < deadline);
  return false;
}

export async function stopBrowserGroups(groups) {
  await signalGroups(groups, 'SIGTERM');
  if (await waitForGroups(groups, 700)) return;
  await signalGroups(groups, 'SIGKILL');
  if (!await waitForGroups(groups, 1000)) throw new Error('BROWSER_CLEANUP');
}
