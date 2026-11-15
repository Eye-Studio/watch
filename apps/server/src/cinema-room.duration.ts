/** Atomic duration-only update for source-scoped advisories on legacy room storage. */
export const EXPECTED_URL_DURATION_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return {0, ''} end
local room = cjson.decode(raw)
if room.source.sourceType ~= 'url' or room.source.mediaUrl ~= ARGV[1] then return {2, raw} end
if raw ~= ARGV[2] then return {3, raw} end
redis.call('SET', KEYS[1], ARGV[3], 'KEEPTTL')
return {1, ARGV[3]}
`;
