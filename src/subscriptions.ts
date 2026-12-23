import { translateMihomoProxies } from './mihomo-to-nodes';
import { saveMihomoTemplate, saveSubscriptions } from './state';
import type { AppState, Env, ShareSubscription } from './types';
import { fetchText, parseConfigText } from './utils';

export async function addShareSubscription(env: Env, state: AppState, input: { name: string; url: string; id?: string }): Promise<ShareSubscription> {
  const name = input.name.trim();
  const url = input.url.trim();
  if (!name || !url) throw new Error('Missing name or url');
  const item: ShareSubscription = { id: input.id || crypto.randomUUID(), name, url, links: [], status: 'pending' };
  state.shareSubs = state.shareSubs.filter((s) => s.id !== item.id && s.name !== item.name).concat(item);
  state.mihomoProviders[item.name] = { type: 'http', url: item.url };
  await Promise.all([saveSubscriptions(env, state), saveMihomoTemplate(env, state)]);
  return updateShareSubscription(env, state, item.id) as Promise<ShareSubscription>;
}

export async function updateShareSubscription(env: Env, state: AppState, id: string): Promise<ShareSubscription | null> {
  const item = state.shareSubs.find((sub) => sub.id === id);
  if (!item) return null;
  const at = new Date().toISOString();
  try {
    item.links = parseShareLinks(await fetchText(item.url, env), item.name);
    item.status = 'ready'; item.updatedAt = at; item.lastAttemptAt = at; item.lastError = undefined; item.size = item.links.join('\n').length;
    await saveSubscriptions(env, state);
    return item;
  } catch (error: any) {
    item.status = 'error'; item.lastAttemptAt = at; item.lastError = error?.message || String(error);
    await saveSubscriptions(env, state);
    throw error;
  }
}

export function parseShareLinks(source: string, name = ''): string[] {
  let text = source.trim();
  if (!text) throw new Error('Empty subscription content');
  if (!/^(?:vmess|vless|trojan|ss|ssr|hysteria|hysteria2|hy2|tuic|anytls):\/\//im.test(text) && /^[A-Za-z0-9+/=\r\n]+$/.test(text)) {
    try { const decoded = atob(text.replace(/\s+/g, '')); if (/(?:vmess|vless|trojan|ss|ssr|hysteria|hysteria2|hy2|tuic|anytls):\/\//i.test(decoded)) text = decoded; } catch { /* source may simply be a config */ }
  }
  const direct = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^(?:vmess|vless|trojan|ss|ssr|hysteria|hysteria2|hy2|tuic|anytls):\/\//i.test(line)).map(normalizeShareLink);
  if (direct.length) return [...new Set(direct)];
  const parsed = parseConfigText(text);
  let nodes: any[] = [];
  if (Array.isArray(parsed?.proxies)) nodes = translateMihomoProxies(text);
  else if (Array.isArray(parsed?.outbounds)) nodes = parsed.outbounds.filter((x: any) => x && ['vmess','vless','trojan','shadowsocks','hysteria','hysteria2','tuic','anytls'].includes(x.type));
  const links = nodes.map(outboundToUri).filter(Boolean);
  if (!links.length) throw new Error(`No supported nodes found${name ? `: ${name}` : ''}`);
  return [...new Set(links)];
}

function formatHost(server: any): string {
  const value = String(server || '').trim();
  if (!value) return '';
  if (value.startsWith('[') && value.endsWith(']')) return value;
  if (value.includes(':')) return `[${value.replace(/%/g, '%25')}]`;
  return encodeURIComponent(value);
}

function normalizeShareLink(link: string): string {
  const match = link.match(/^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([?#].*)?$/i);
  if (!match) return link;
  const [, scheme, authority, rest = ''] = match;
  const at = authority.lastIndexOf('@');
  const userinfo = at >= 0 ? authority.slice(0, at + 1) : '';
  const hostport = at >= 0 ? authority.slice(at + 1) : authority;
  let host = hostport, port = '';
  if (hostport.startsWith('[')) {
    const close = hostport.indexOf(']');
    if (close > 0) { host = hostport.slice(0, close + 1); port = hostport.slice(close + 1); }
  } else {
    const colon = hostport.lastIndexOf(':');
    if (colon > 0) { host = hostport.slice(0, colon); port = hostport.slice(colon); }
  }
  if (/%3a/i.test(host)) {
    try {
      const decoded = decodeURIComponent(host);
      if (decoded.includes(':')) host = `[${decoded.replace(/%/g, '%25')}]`;
    } catch { /* keep original authority */ }
  }
  return `${scheme}${userinfo}${host}${port}${rest}`;
}

function outboundToUri(n: any): string {
  const host = formatHost(n.server), port = Number(n.server_port || 0), tag = encodeURIComponent(n.tag || 'node');
  if (!host || !port) return '';
  const tls = n.tls?.enabled ? n.tls : null, tr = n.transport || {};
  const query = new URLSearchParams();
  if (tls) { query.set('security', tls.reality?.enabled ? 'reality' : 'tls'); if (tls.server_name) query.set('sni', tls.server_name); if (tls.insecure) query.set('allowInsecure', '1'); if (tls.alpn?.length) query.set('alpn', tls.alpn.join(',')); }
  if (tr.type) { query.set('type', tr.type); const transportPath = tr.type === 'grpc' ? tr.service_name : tr.path; if (transportPath) query.set(tr.type === 'grpc' ? 'serviceName' : 'path', transportPath); const h = tr.headers?.Host || tr.host; if (h) query.set('host', h); if (tr.mode) query.set('mode', tr.mode); }
  if (tls?.utls?.fingerprint) query.set('fp', tls.utls.fingerprint);
  if (tls?.reality?.public_key) query.set('pbk', tls.reality.public_key);
  if (tls?.reality?.short_id) query.set('sid', tls.reality.short_id);
  const q=query.toString();
  if (n.type === 'vmess') return `vmess://${btoa(unescape(encodeURIComponent(JSON.stringify({v:'2',ps:n.tag,add:n.server,port:String(port),id:n.uuid,aid:String(n.alter_id||0),scy:n.security||'auto',net:tr.type||'tcp',type:'none',host:tr.headers?.Host||'',path:tr.path||'',tls:tls?'tls':'',sni:tls?.server_name||''}))))}`;
  if (n.type === 'vless') { const qs=[q,`encryption=none`,n.flow?`flow=${encodeURIComponent(n.flow)}`:''].filter(Boolean).join('&'); return `vless://${encodeURIComponent(n.uuid||'')}@${host}:${port}?${qs}#${tag}`; }
  if (n.type === 'trojan') return `trojan://${encodeURIComponent(n.password||'')}@${host}:${port}?${q}#${tag}`;
  if (n.type === 'hysteria2') {
    const hy2 = new URLSearchParams();
    if (tls?.server_name) hy2.set('sni', tls.server_name);
    if (tls?.insecure) hy2.set('insecure', '1');
    if (tls?.alpn?.length) hy2.set('alpn', tls.alpn.join(','));
    const ech = getEchConfig(tls?.ech);
    if (ech) hy2.set('ech', ech);
    if (n.up_mbps !== undefined) hy2.set('upmbps', String(n.up_mbps));
    if (n.down_mbps !== undefined) hy2.set('downmbps', String(n.down_mbps));
    if (n.obfs?.type) hy2.set('obfs', n.obfs.type);
    if (n.obfs?.password) hy2.set('obfs-password', n.obfs.password);
    return `hysteria2://${encodeURIComponent(n.password||'')}@${host}:${port}/?${hy2.toString()}#${tag}`;
  }
  if (n.type === 'hysteria') return `hysteria://${encodeURIComponent(n.auth_str||n.auth||n.password||'')}@${host}:${port}?${q}#${tag}`;
  if (n.type === 'tuic') return `tuic://${encodeURIComponent(n.uuid||'')}:${encodeURIComponent(n.password||'')}@${host}:${port}?${q}#${tag}`;
  if (n.type === 'anytls') return `anytls://${encodeURIComponent(n.password||'')}@${host}:${port}?${q}#${tag}`;
  if (n.type === 'shadowsocks') {
    const user = btoa(unescape(encodeURIComponent(`${n.method || n.cipher}:${n.password}`)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    const plugin = n.plugin ? serializeShadowsocksPlugin(n.plugin, n.plugin_opts || n['plugin-opts']) : '';
    const pluginQuery = plugin ? `/?${new URLSearchParams({ plugin }).toString()}` : '';
    return `ss://${user}@${host}:${port}${pluginQuery}#${tag}`;
  }
  return '';
}

function serializeShadowsocksPlugin(name: string, options: any): string {
  const parts = [name];
  if (options && typeof options === 'object') {
    for (const [key, value] of Object.entries(options)) {
      if (value === undefined || value === null || value === false || value === '') continue;
      if (value === true) parts.push(escapePluginOption(key));
      else parts.push(`${escapePluginOption(key)}=${escapePluginOption(String(value))}`);
    }
  }
  return parts.join(';');
}

function escapePluginOption(value: string): string {
  return value.replace(/[\\;=:]/g, (char) => `\\${char}`);
}

function getEchConfig(ech: any): string {
  if (!ech?.enabled || !ech.config) return '';
  const lines = Array.isArray(ech.config) ? ech.config : String(ech.config).split(/\r?\n/);
  return lines.map(String).map((line: string) => line.trim())
    .filter((line: string) => line && !line.startsWith('-----BEGIN ') && !line.startsWith('-----END '))
    .join('');
}
