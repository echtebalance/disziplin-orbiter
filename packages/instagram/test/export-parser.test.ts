import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { parseListJson, extractFromZip, kindOfFile, mergeLists, zipDate, dateFromName, ExportError, MAX_ZIP_FILES, activityKindOfFile, parseActivityJson, MAX_ACTIVITY_TOTAL_BYTES } from '../src/export-parser.ts';

// Aktuelles Format: following.json als Objekt, Name in "title"
const following = JSON.stringify({
  relationships_following: [
    { title: 'Anna.Fit', string_list_data: [{ href: 'https://www.instagram.com/_u/anna.fit', timestamp: 1700000000 }] },
    { title: '', string_list_data: [{ href: 'https://www.instagram.com/ben_lifts/', timestamp: 1700000100 }] },
  ],
});
// followers_1.json als Array, Name in "value"
const followers = JSON.stringify([
  { title: '', string_list_data: [{ value: 'carla', href: 'https://www.instagram.com/carla', timestamp: 1690000000 }] },
  { title: '', string_list_data: [{ value: '<script>', timestamp: 1 }] }, // ungültig, wird verworfen
]);

test('erkennt Dateinamen', () => {
  assert.equal(kindOfFile('connections/followers_and_following/following.json'), 'following');
  assert.equal(kindOfFile('followers_12.json'), 'follower');
  assert.equal(kindOfFile('followers.html'), null);
  assert.equal(kindOfFile('close_friends.json'), null);
});

test('liest Following im Objekt-Format, auch Namen nur aus dem Link', () => {
  const list = parseListJson(following, 'following');
  assert.deepEqual(list.map((e) => e.username), ['anna.fit', 'ben_lifts']);
  assert.equal(list[0]!.followedAt?.toISOString(), new Date(1700000000 * 1000).toISOString());
});

test('liest Follower im Array-Format und verwirft ungültige Namen', () => {
  assert.deepEqual(parseListJson(followers, 'follower').map((e) => e.username), ['carla']);
});

test('HTML statt JSON gibt eine verständliche Fehlermeldung', () => {
  assert.throws(() => parseListJson('<html></html>', 'follower'), (e) => e instanceof ExportError && /JSON/.test(e.message));
});

test('ZIP: nur relevante Dateien werden entpackt', () => {
  const zip = zipSync({
    'connections/followers_and_following/following.json': strToU8(following),
    'connections/followers_and_following/followers_1.json': strToU8(followers),
    'your_instagram_activity/messages/inbox/x.json': strToU8('{"geheim": true}'),
  });
  const { files, hasHtml } = extractFromZip(zip);
  assert.equal(hasHtml, false);
  assert.deepEqual(files.map((f) => f.kind).sort(), ['follower', 'following']);
});

test('ZIP im HTML-Format wird erkannt', () => {
  const zip = zipSync({ 'connections/followers_and_following/followers_1.html': strToU8('<html/>') });
  assert.deepEqual(extractFromZip(zip), { files: [], activity: [], activitySkipped: false, hasHtml: true });
});

test('kaputte ZIP gibt eine verständliche Fehlermeldung', () => {
  assert.throws(() => extractFromZip(new Uint8Array([1, 2, 3])), ExportError);
});

test('mehrere Follower-Dateien werden ohne Doppelte zusammengeführt', () => {
  const e = (u: string) => ({ username: u, followedAt: null });
  const merged = mergeLists([
    { kind: 'follower', entries: [e('a'), e('b')] },
    { kind: 'follower', entries: [e('b'), e('c')] },
    { kind: 'following', entries: [e('x')] },
  ]);
  assert.deepEqual(merged.followers.map((x) => x.username), ['a', 'b', 'c']);
  assert.deepEqual(merged.following.map((x) => x.username), ['x']);
});

test('Datum des Exports aus der ZIP und aus dem Dateinamen', () => {
  const zip = zipSync({
    'connections/followers_and_following/following.json': [strToU8(following), { mtime: new Date(2025, 10, 28, 12, 0, 0) }],
    'connections/followers_and_following/followers_1.json': [strToU8(followers), { mtime: new Date(2025, 10, 27, 12, 0, 0) }],
    'media/foto.jpg': [strToU8('x'), { mtime: new Date(2026, 0, 5, 12, 0, 0) }], // zählt nicht
  });
  assert.equal(zipDate(zip)?.toISOString(), '2025-11-28T12:00:00.000Z');
  assert.equal(zipDate(new Uint8Array([1, 2, 3])), null);
  assert.equal(dateFromName('instagram-echte_balance-2025-11-28-AbCd.zip')?.toISOString(), '2025-11-28T00:00:00.000Z');
  assert.equal(dateFromName('export.zip'), null);
  assert.equal(dateFromName('x-2025-02-30.zip'), null, 'kein echtes Datum');
});

test('ZIP-Bombe: zu viele oder zusammen zu große Listen werden abgelehnt, bevor alles entpackt ist', () => {
  // viele kleine Listen: mehr als MAX_ZIP_FILES
  const many: Record<string, Uint8Array> = {};
  for (let i = 1; i <= MAX_ZIP_FILES + 1; i++) many[`followers_${i}.json`] = strToU8('[]');
  assert.throws(() => extractFromZip(zipSync(many)), /zu groß oder enthält zu viele/);
  // wenige, aber zusammen über der Grenze (3 × 25 MB Leerzeichen, gepackt nur wenige KB)
  const big = new Uint8Array(25 * 1024 * 1024).fill(32);
  const bomb = zipSync({ 'followers_1.json': big, 'followers_2.json': big, 'following.json': big }, { level: 9 });
  assert.ok(bomb.length < 1024 * 1024);
  assert.throws(() => extractFromZip(bomb), ExportError);
  // ungepackt mit falscher Größenangabe (1 Byte): es zählt, was wirklich drinsteht
  const liar = zipSync({ 'followers_1.json': big, 'followers_2.json': big }, { level: 0 });
  const view = new DataView(liar.buffer, liar.byteOffset, liar.byteLength);
  let patched = 0;
  for (let i = liar.length - 400; i < liar.length - 46; i++) if (view.getUint32(i, true) === 0x02014b50) { view.setUint32(i + 24, 1, true); patched++; }
  assert.equal(patched, 2);
  assert.throws(() => extractFromZip(liar), /zu groß oder enthält zu viele/);
  // genau an der Grenze der Anzahl geht es noch
  const ok: Record<string, Uint8Array> = { 'following.json': strToU8('[]') };
  for (let i = 1; i < MAX_ZIP_FILES; i++) ok[`followers_${i}.json`] = strToU8('[]');
  assert.equal(extractFromZip(zipSync(ok)).files.length, MAX_ZIP_FILES);
});

// ---------- Like-Runde: weitere Dateien aus dem Export ----------

test('Like-Runde: erkennt die Aktivitäts-Dateien, Nachrichten und Unbekanntes nie', () => {
  assert.equal(activityKindOfFile('your_instagram_activity/likes/liked_posts.json'), 'liked_post');
  assert.equal(activityKindOfFile('your_instagram_activity/story_interactions/story_likes.json'), 'liked_story');
  assert.equal(activityKindOfFile('likes/liked_comments.json'), 'liked_comment');
  assert.equal(activityKindOfFile('ads_information/ads_and_topics/suggested_profiles_viewed.json'), 'suggested');
  assert.equal(activityKindOfFile('logged_information/recent_searches/profile_searches.json'), 'searched');
  assert.equal(activityKindOfFile('recent_searches/account_searches.json'), 'searched');
  assert.equal(activityKindOfFile('connections/followers_and_following/blocked_profiles.json'), 'blocked');
  assert.equal(activityKindOfFile('restricted_profiles.json'), 'restricted');
  assert.equal(activityKindOfFile("accounts_you're_not_interested_in.json"), 'not_interested');
  assert.equal(activityKindOfFile('removed_suggestions.json'), 'dismissed');
  assert.equal(activityKindOfFile('your_instagram_activity/messages/inbox/x/message_1.json'), null);
  assert.equal(activityKindOfFile('following.json'), null);
  assert.equal(activityKindOfFile('post_comments_1.json'), null, 'eigene Kommentare werden nicht gelesen');
});

test('Like-Runde: drei Aufbauten (title, string_map_data, label_values), nur Name und Zeit', () => {
  // älter: title + string_list_data
  const old = JSON.stringify({ likes_media_likes: [
    { title: 'Anna.Fit', string_list_data: [{ href: 'https://www.instagram.com/p/abc/', value: '👍', timestamp: 1700000000 }] },
    { title: '', string_list_data: [{ href: 'https://www.instagram.com/p/xyz/', value: '👍', timestamp: 1 }] }, // kein Name: weg
  ] });
  assert.deepEqual(parseActivityJson(old).map((e) => [e.username, e.at?.toISOString()]), [['anna.fit', '2023-11-14T22:13:20.000Z']]);
  // string_map_data
  const map = JSON.stringify({ searches_user: [
    { string_map_data: { Search: { value: 'ben_lifts', timestamp: 1700000100 } } },
    { string_map_data: { Search: { value: 'kein name mit leer' } } },
  ] });
  assert.deepEqual(parseActivityJson(map).map((e) => e.username), ['ben_lifts']);
  // label_values (neuer), verschachtelt
  const labels = JSON.stringify([
    { timestamp: 1700000200, media: [], label_values: [{ label: 'URL', value: 'https://www.instagram.com/p/q/' },
      { label: 'Owner', title: '', dict: [{ dict: [{ label: 'Name', value: 'Carla Fit' }, { label: 'Username', value: 'carla.fit' }] }] }] },
  ]);
  assert.deepEqual(parseActivityJson(labels).map((e) => [e.username, e.at?.getTime()]), [['carla.fit', 1700000200000]]);
  // Profil-Link als Ersatz (Sperrlisten), Beitrags-Link nie
  const links = JSON.stringify({ relationships_blocked_users: [
    { title: '', string_list_data: [{ href: 'https://www.instagram.com/_u/dora.x', timestamp: 5 }] },
    { title: '', string_list_data: [{ href: 'https://www.instagram.com/reel/abc' }] },
  ] });
  assert.deepEqual(parseActivityJson(links).map((e) => e.username), ['dora.x']);
  assert.throws(() => parseActivityJson('kein json'), ExportError);
  assert.deepEqual(parseActivityJson('{}'), []);
});

test('Like-Runde: Aktivität nur auf Wunsch entpackt, zu groß = nur sie fällt weg, die Listen kommen trotzdem', () => {
  const liked = JSON.stringify({ likes_media_likes: [{ title: 'anna', string_list_data: [{ timestamp: 1700000000 }] }] });
  const zip = zipSync({
    'connections/followers_and_following/following.json': strToU8(following),
    'connections/followers_and_following/followers_1.json': strToU8(followers),
    'your_instagram_activity/likes/liked_posts.json': strToU8(liked),
    'your_instagram_activity/messages/inbox/x/message_1.json': strToU8('{"geheim":1}'),
  });
  const plain = extractFromZip(zip);
  assert.equal(plain.files.length, 2);
  assert.equal(plain.activity.length, 0, 'ohne Wunsch keine Aktivität');
  const withAct = extractFromZip(zip, { activity: true });
  assert.deepEqual(withAct.activity.map((f) => f.source), ['liked_post'], 'Nachrichten nie');
  assert.equal(withAct.activitySkipped, false);
  // zu große Aktivität: übersprungen, Listen bleiben
  const big = new Uint8Array(Math.ceil(MAX_ACTIVITY_TOTAL_BYTES / 2) + 1).fill(32);
  const bomb = zipSync({
    'following.json': strToU8(following), 'followers_1.json': strToU8(followers),
    'a/liked_posts.json': big, 'b/story_likes.json': big, 'c/liked_comments.json': big,
  }, { level: 9 });
  const x = extractFromZip(bomb, { activity: true });
  assert.equal(x.files.length, 2);
  assert.equal(x.activity.length, 0);
  assert.equal(x.activitySkipped, true);
  // Datum der Aktivitäts-Dateien getrennt von den Listen
  const dated = zipSync({
    'following.json': [strToU8(following), { mtime: new Date(2025, 10, 1, 12) }],
    'liked_posts.json': [strToU8(liked), { mtime: new Date(2025, 11, 1, 12) }],
  });
  assert.equal(zipDate(dated)?.toISOString(), '2025-11-01T12:00:00.000Z');
  assert.equal(zipDate(dated, activityKindOfFile)?.toISOString(), '2025-12-01T12:00:00.000Z');
});
