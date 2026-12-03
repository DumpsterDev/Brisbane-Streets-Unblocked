// Every mission, in the order the mission list shows them. PURE (no three.js), so tools/test_missions.mjs can load it.
import schooner from './m_schooner.js';
import origin from './m_origin.js';
import afl from './m_afl.js';
import magpie from './m_magpie.js';
import ibis from './m_ibis.js';
import pie from './m_pie.js';
import riverfire from './m_riverfire.js';
import storm from './m_storm.js';
import bus from './m_bus.js';
import jacaranda from './m_jacaranda.js';
import busker from './m_busker.js';
import first from './m_first.js';
import crew from './m_crew.js';
import race from './m_race.js';

// (first: the First Ride is hidden since 2026-10-10 - no Jas in the city, never offered; only ?intro=1 / tests start it)
export const MISSIONS = [schooner, origin, afl, magpie, ibis, pie, riverfire, storm, bus, jacaranda, busker, crew, race, first];
export const byId = id => MISSIONS.find(m => m.id === id) || null;
