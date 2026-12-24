// server.js — Live UK Radio Metadata Backend (All 7 Stations)
const express = require('express');
const cors = require('cors');

const app = express();
app.use(cors());

const PORT = process.env.PORT || 3001;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const stationCache = {};

const STATION_SOURCES = {

  bbc_radio_1: {
    name: 'BBC Radio 1',
    type: 'bbc',
    serviceId: 'bbc_radio_one'
  },
  bbc_radio_1_dance: {
    name: 'Radio 1 Dance',
    type: 'bbc',
    serviceId: 'bbc_radio_one_dance'
  },
  bbc_1xtra: {
    name: 'BBC Radio 1Xtra',
    type: 'bbc',
    serviceId: 'bbc_1xtra'
  },
  capital_birmingham: {
    name: 'Capital FM Birmingham',
    type: 'onlineradiobox',
    url: 'https://onlineradiobox.com/uk/capitalfmuk/playlist/'
  },
  heart_west_mids: {
    name: 'Heart West Midlands',
    type: 'onlineradiobox',
    url: 'https://onlineradiobox.com/uk/heartuk/playlist/'
  },
    gaydio: {
    name: 'Gaydio',
    type: 'onlineradiobox',
    url: 'https://onlineradiobox.com/uk/gaydio/playlist/'
  },
  capital_xtra: {
    name: 'Capital XTRA',
    type: 'onlineradiobox',
    url: 'https://onlineradiobox.com/uk/capitalxtra/playlist/'
  }
  
};
const bpmCache = new Map();

const CAMELOT_MAP = {
  'Abm': '1A', 'G#m': '1A', 'B': '1B', 'Cb': '1B',
  'Ebm': '2A', 'D#m': '2A', 'F#': '2B', 'Gb': '2B',
  'Bbm': '3A', 'A#m': '3A', 'Db': '3B', 'C#': '3B',
  'Fm': '4A', 'Ab': '4B', 'G#': '4B',
  'Cm': '5A', 'Eb': '5B', 'D#': '5B',
  'Gm': '6A', 'Bb': '6B', 'A#': '6B',
  'Dm': '7A', 'F': '7B',
  'Am': '8A', 'C': '8B',
  'Em': '9A', 'G': '9B',
  'Bm': '10A', 'D': '10B',
  'F#m': '11A', 'Gbm': '11A', 'A': '11B',
  'C#m': '12A', 'Dbm': '12A', 'E': '12B'
};

async function enrichWithBpmKey(tracks) {
  const apiKey = process.env.GETSONGBPM_API_KEY;
  if (!apiKey) return tracks;

  return Promise.all(
    tracks.map(async (track) => {
      const cleanArtist = (track.artist || '').split(/feat\.?|ft\.?|&| x /i)[0].trim();
      const cacheKey = `${cleanArtist.toLowerCase()}::${(track.title || '').toLowerCase()}`;

      if (bpmCache.has(cacheKey)) {
        return { ...track, ...bpmCache.get(cacheKey) };
      }

      try {
        const lookup = encodeURIComponent(`song:${track.title} artist:${cleanArtist}`);
        const url = `https://api.getsong.co/search/?api_key=${apiKey}&type=both&lookup=${lookup}`;
        const res = await fetch(url, { headers: { 'User-Agent': 'LiveRadioTracker/1.0' } });
        if (!res.ok) return track;

        const data = await res.json();
        const hit = Array.isArray(data.search) ? data.search[0] : null;
        if (!hit) {
          bpmCache.set(cacheKey, { bpm: null, key: null, camelot: null });
          return track;
        }

        const bpm = hit.tempo ? Number(hit.tempo) : null;
        const key = hit.key_of || null;
        const camelot = key ? (CAMELOT_MAP[key] || null) : null;

        const meta = { bpm, key, camelot };
        bpmCache.set(cacheKey, meta);
        return { ...track, ...meta };
      } catch {
        return track;
      }
    })
  );
}

async function fetchBBC(serviceId) {
  const url = `https://rms.api.bbc.co.uk/v2/services/${serviceId}/segments/latest?experience=domestic&limit=10`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'LiveRadioTracker/1.0' }
  });
  if (!res.ok) throw new Error(`BBC API returned ${res.status}`);
  const json = await res.json();

  const items = (json.data || []).filter(
    (item) => item.segment_type === 'music' || item.titles
  );

  let cursorMs = Date.now();

  return items.map((item, idx) => {
    const titles = item.titles || {};
    const durationSec = item.duration || 210;
    const rawTime = item.start_time || item.offset?.start_time || item.published_time;

    let startedAt;
    if (rawTime && !isNaN(new Date(rawTime).getTime())) {
      startedAt = new Date(rawTime).toISOString();
      cursorMs = new Date(rawTime).getTime();
    } else {
      if (idx > 0) cursorMs -= durationSec * 1000;
      startedAt = new Date(cursorMs).toISOString();
    }

    return {
      artist: titles.primary || 'Unknown Artist',
      title: titles.secondary || titles.tertiary || 'Unknown Track',
      startedAt,
      durationSec,
      bpm: null,
      key: null,
      camelot: null,
    };
  });
}

function decodeHtml(str) {
  return String(str || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&#039;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchOnlineRadioBox(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-GB,en;q=0.9'
    }
  });
  if (!res.ok) throw new Error(`OnlineRadioBox returned ${res.status}`);
  const html = await res.text();

  const tracks = [];
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  let cursorMs = Date.now();

  while ((rowMatch = rowRegex.exec(html)) !== null && tracks.length < 30) {
    const rowHtml = rowMatch[1];
    const tdMatches = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)];
    if (tdMatches.length < 2) continue;

    const rawTime = decodeHtml(tdMatches[0][1]);
    const rawTrack = decodeHtml(tdMatches[1][1]);

    if (!rawTrack || rawTrack.length < 3 || !rawTrack.includes(' - ')) continue;

    const parts = rawTrack.split(' - ');
    const artist = parts[0].trim();
    const title = parts.slice(1).join(' - ').trim();

    const now = new Date();
    const startedAt = new Date(cursorMs);
    const timeMatch = rawTime.match(/(\d{1,2}):(\d{2})/);

    if (timeMatch) {
      startedAt.setHours(parseInt(timeMatch[1], 10), parseInt(timeMatch[2], 10), 0, 0);
      if (startedAt.getTime() > now.getTime() + 5 * 60 * 1000) {
        startedAt.setDate(startedAt.getDate() - 1);
      }
      cursorMs = startedAt.getTime();
    } else {
      if (tracks.length > 0) cursorMs -= 200 * 1000; // stagger ~3m20s backward
      startedAt.setTime(cursorMs);
    }

    tracks.push({
      artist,
      title,
      startedAt: startedAt.toISOString(),
      durationSec: 200,
      bpm: null,
      key: null,
      camelot: null,
    });
  }

  return tracks;
}

app.get('/api/:stationId/tracks', async (req, res) => {
  const { stationId } = req.params;
  const source = STATION_SOURCES[stationId];

  if (!source) {
    return res.status(404).json({ error: `Unknown station: ${stationId}` });
  }

  try {
    const now = Date.now();
    const cached = stationCache[stationId];

    if (cached && now - cached.fetchedAt < 20000) {
      return res.json(cached.payload);
    }

    let tracks = [];
    if (source.type === 'bbc') {
      tracks = await fetchBBC(source.serviceId);
    } else {
      tracks = await fetchOnlineRadioBox(source.url);
    }

    const cutoff = now - TWO_HOURS_MS;
const filteredTracks = tracks.filter(
  (t) => new Date(t.startedAt).getTime() >= cutoff
);
// Keep 2h window for BBC, but don't wipe out Online Radio Box history if timestamps fall short
const recentTracks = (source.type === 'bbc' && filteredTracks.length > 0)
  ? filteredTracks
  : tracks;
const finalTracks = await enrichWithBpmKey(recentTracks.slice(0, 20));

    const payload = {
      station: source.name,
      stationId,
      updatedAt: new Date().toISOString(),
              tracks: finalTracks
    };

    stationCache[stationId] = { fetchedAt: now, payload };
    res.json(payload);
  } catch (err) {
    console.error(`[${stationId}] Fetch error:`, err.message);
    res.status(502).json({ error: err.message, tracks: [] });
  }
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, stations: Object.keys(STATION_SOURCES) });
});

app.listen(PORT, () => {
  console.log(`Live Radio Tracker API running on port ${PORT}`);
});
