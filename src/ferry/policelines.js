// Everything the Water Police say (src/ferry/police.js, policecrew.js), in ONE table: id -> who, text, situation. Said
// only through policeSay() (the subtitles; and the voice, when a recorded line exists for the id - a voice pass hooks
// ctx.voice(id, line) and plays the pre-rendered clip). Groups pick one line of a kind at random.
//
//   policeSay(ctx, idOrGroup, { secs, speak, place })   -> the line said (or null)
//   POLICE_LINES[id]  { who: 'pa' | 'radio' | 'officer' | 'narration' | 'bust', text, situation }
//   POLICE_GROUPS[group]  [ids]
export const POLICE_LINES = Object.freeze({
  // the launch's PA, by what you're on
  pa_stop_vessel:     { who: 'pa', situation: 'chasing a stolen ferry', text: 'Water Police (PA): "STOP THE VESSEL. Throttle back and stand away from the helm."' },
  pa_qps_stop:        { who: 'pa', situation: 'chasing a stolen ferry', text: 'Water Police (PA): "This is the Queensland Police. Stop your vessel now."' },
  pa_not_licensed:    { who: 'pa', situation: 'chasing a stolen ferry', text: 'Water Police (PA): "You are not a licensed master. STOP THE BOAT."' },
  pa_jetski_stop:     { who: 'pa', situation: 'chasing a jet ski', text: 'Water Police (PA): "Rider on the jet ski - stop your vessel NOW."' },
  pa_jetski_kill:     { who: 'pa', situation: 'chasing a jet ski', text: 'Water Police (PA): "Pull over and kill the engine. Hands where we can see them."' },
  pa_jetski_police:   { who: 'pa', situation: 'chasing a jet ski', text: 'Water Police (PA): "Jet ski rider, this is the police. STOP."' },
  pa_swim_stay:       { who: 'pa', situation: 'coming for a swimmer', text: 'Water Police (PA): "Stay where you are. We\'re coming to you."' },
  pa_swim_hands:      { who: 'pa', situation: 'coming for a swimmer', text: 'Water Police (PA): "Swimmer! Stop and raise your hands!"' },
  // the radio, as launches join
  radio_en_route:     { who: 'radio', situation: 'the first launch is dispatched', text: 'Police radio: "Water Police vessel en route. Intercepting on the river."' },
  radio_on_river:     { who: 'radio', situation: 'the first launch is dispatched', text: 'Police radio: "QPS Water Police are on the river."' },
  radio_second_unit:  { who: 'radio', situation: 'another launch joins', text: 'Police radio: "Second Water Police unit joining the pursuit."' },
  radio_cut_bow:      { who: 'radio', situation: 'another launch joins', text: 'Police radio: "Another launch moving to cut him off."' },
  radio_box_in:       { who: 'radio', situation: 'another launch joins', text: 'Police radio: "All water units, box him in."' },
  // the officers on deck
  officer_stop:       { who: 'officer', situation: 'gun up, the warning before firing', text: 'QPS (from the launch): "Police! Stop the vessel!"' },
  officer_hands:      { who: 'officer', situation: 'gun up, the warning before firing', text: 'QPS: "Hands where we can see them!"' },
  officer_will_fire:  { who: 'officer', situation: 'gun up, the warning before firing', text: 'QPS: "Stop or we will fire!"' },
  officer_get_down:   { who: 'officer', situation: 'you stopped: holding fire', text: 'QPS: "Stay where you are! Hands up!"' },
  officer_dont_move:  { who: 'officer', situation: 'you stopped: holding fire', text: 'QPS: "Don\'t move! Keep your hands where we can see them!"' },
  officer_reload:     { who: 'officer', situation: 'out of rounds, reloading', text: 'QPS: "Reloading!"' },
  officer_changing:   { who: 'officer', situation: 'out of rounds, reloading', text: 'QPS: "Mag change - cover me!"' },
  officer_rammed:     { who: 'officer', situation: 'the launch rammed, thrown about', text: 'QPS: "Whoa! Hold on!"' },
  officer_overboard:  { who: 'officer', situation: 'an officer knocked over the side', text: 'QPS: "Officer down - man overboard!"' },
  officer_ram_warn:   { who: 'officer', situation: 'you rammed the launch', text: 'Water Police: "WHOA! Ram us again and see what happens!"' },
  narr_launch_spins:  { who: 'narration', situation: 'you rammed the launch', text: 'CRUNCH. The police launch spins away.' },
  // ---- the river voice pass (2026-10-17: src/ferry/water_lines.js records every line here): more of each kind, and
  //      moments the code can call when it has them (stopped, about to fire, shooting, boarding, the arrest, the radio
  //      between launches, rammed / custody / lost on the radio)
  pa_cut_engines:     { who: 'pa', situation: 'chasing a stolen ferry', text: 'Water Police (PA): "Cut your engines and stand away from the helm!"' },
  pa_hands_controls:  { who: 'pa', situation: 'chasing a stolen ferry', text: 'Water Police (PA): "Hands where we can see them! Step away from the controls!"' },
  pa_passengers:      { who: 'pa', situation: 'chasing a stolen ferry', text: 'Water Police (PA): "You have passengers aboard. Stop the vessel. Stop it now."' },
  pa_pull_over:       { who: 'pa', situation: 'chasing a stolen ferry', text: 'Water Police (PA): "Pull that ferry over. Yes. YOU."' },
  pa_final_warning:   { who: 'pa', situation: 'chasing a stolen ferry', text: 'Water Police (PA): "This is your final warning. Stop the vessel."' },
  pa_jetski_hands:    { who: 'pa', situation: 'chasing a jet ski', text: 'Water Police (PA): "Kill the engine and put your hands on your head!"' },
  pa_swim_face:       { who: 'pa', situation: 'coming for a swimmer', text: 'Water Police (PA): "Stop swimming. Turn and face the boat."' },
  pa_alongside:       { who: 'pa', situation: 'you stopped: coming alongside', text: 'Water Police (PA): "Stay right where you are. We\'re coming alongside."' },
  pa_boarding:        { who: 'pa', situation: 'you stopped: coming alongside', text: 'Water Police (PA): "Keep your hands up. Don\'t move. Officers boarding."' },
  pa_engines_off:     { who: 'pa', situation: 'you stopped: coming alongside', text: 'Water Police (PA): "Good. Engines off. Hands on your head."' },
  pa_will_fire:       { who: 'pa', situation: 'the last warning before they open fire', text: 'Water Police (PA): "Stop the vessel or we will fire!"' },
  pa_armed_final:     { who: 'pa', situation: 'the last warning before they open fire', text: 'Water Police (PA): "Armed police! Final warning! Stop the vessel!"' },
  pa_ram_again:       { who: 'pa', situation: 'you rammed the launch', text: 'Water Police (PA): "Ram us again and see what happens!"' },
  pa_assault:         { who: 'pa', situation: 'you rammed the launch', text: 'Water Police (PA): "That\'s assaulting police, that is! Stop the vessel!"' },
  radio_stolen_cat:   { who: 'radio', situation: 'the first launch is dispatched', text: 'Police radio: "Water Police vessel en route to the stolen CityCat."' },
  radio_unit_one:     { who: 'radio', situation: 'the first launch is dispatched', text: 'Water Police One (radio): "Water Police One, on the water. Intercepting the ferry."' },
  radio_two_joining:  { who: 'radio', situation: 'another launch joins', text: 'Water Police Two (radio): "Water Police Two, joining. Coming up on his starboard side."' },
  radio_three_scene:  { who: 'radio', situation: 'another launch joins', text: 'Water Police Three (radio): "Water Police Three, on scene. Holding the reach downstream."' },
  radio_across_bow:   { who: 'radio', situation: 'two or more launches: chatter between them', text: 'Water Police Two (radio): "Water Police Two, cutting across his bow."' },
  radio_port_quarter: { who: 'radio', situation: 'two or more launches: chatter between them', text: 'Water Police One (radio): "One to Two, I\'m on his port quarter. Push him toward the bank."' },
  radio_turning:      { who: 'radio', situation: 'two or more launches: chatter between them', text: 'Water Police One (radio): "He\'s turning! He\'s turning! Watch your wash, Two!"' },
  radio_block_bend:   { who: 'radio', situation: 'two or more launches: chatter between them', text: 'Water Police One (radio): "Three, block the channel at the next bend."' },
  radio_fifty_knots:  { who: 'radio', situation: 'two or more launches: chatter between them', text: 'Water Police Two (radio): "Copy. Matching speed. He\'s doing well over fifty knots in a ferry."' },
  radio_no_ramming:   { who: 'radio', situation: 'two or more launches: chatter between them', text: 'Police radio: "Passengers aboard. No ramming. I repeat, no ramming."' },
  radio_pontoon:      { who: 'radio', situation: 'two or more launches: chatter between them', text: 'Water Police Three (radio): "He\'s heading for the pontoon! Cut him off, cut him off!"' },
  radio_lost_visual:  { who: 'radio', situation: 'two or more launches: chatter between them', text: 'Water Police Two (radio): "Lost visual. ...No, there he is. Coming out from under the bridge."' },
  radio_rammed:       { who: 'radio', situation: 'a launch rammed hard', text: 'Water Police (radio): "We\'ve been rammed! We\'ve been rammed! We\'re taking on water!"' },
  radio_officer_water: { who: 'radio', situation: 'a launch rammed hard', text: 'Water Police (radio): "He hit us! Officer in the water! Officer in the water!"' },
  radio_custody:      { who: 'radio', situation: 'busted on the river', text: 'Police radio: "Offender in custody. One CityCat recovered. Very slightly dented."' },
  radio_secured:      { who: 'radio', situation: 'busted on the river', text: 'Police radio: "Water Police to dispatch: vessel secured, offender detained."' },
  radio_lost_him:     { who: 'radio', situation: 'you got away on the river', text: 'Police radio: "Dispatch, we\'ve lost him on the river. Standing down."' },
  radio_no_sign:      { who: 'radio', situation: 'you got away on the river', text: 'Police radio: "No sign of the vessel. Water units returning to base."' },
  officer_down_down:  { who: 'officer', situation: 'gun up, the warning before firing', text: 'QPS: "Get down! Get down!"' },
  officer_stay_low:   { who: 'officer', situation: 'gun up, the warning before firing', text: 'QPS: "Stay low! He\'s coming about!"' },
  officer_shots:      { who: 'officer', situation: 'opening fire', text: 'QPS: "Shots fired! Shots fired!"' },
  officer_engaging:   { who: 'officer', situation: 'opening fire', text: 'QPS: "Engaging! Engaging!"' },
  officer_contact:    { who: 'officer', situation: 'opening fire', text: 'QPS: "Contact! On the ferry!"' },
  officer_out:        { who: 'officer', situation: 'out of rounds, reloading', text: 'QPS: "I\'m out! Reloading!"' },
  officer_hands_up:   { who: 'officer', situation: 'you stopped: holding fire', text: 'QPS: "Hands up! Hands UP!"' },
  officer_no_muscle:  { who: 'officer', situation: 'you stopped: holding fire', text: 'QPS: "Don\'t you move a muscle!"' },
  officer_brace:      { who: 'officer', situation: 'the launch rammed, thrown about', text: 'QPS: "He\'s rammed us! Brace! Brace!"' },
  officer_hold_on:    { who: 'officer', situation: 'the launch rammed, thrown about', text: 'QPS: "Hold on to something!"' },
  officer_mob:        { who: 'officer', situation: 'an officer knocked over the side', text: 'QPS: "Man overboard! Man overboard!"' },
  officer_ring:       { who: 'officer', situation: 'an officer knocked over the side', text: 'QPS: "Get him out of the water! Throw the ring!"' },
  officer_im_right:   { who: 'officer', situation: 'an officer knocked over the side (the one in the water)', text: 'QPS (in the water): "I\'m right! I\'m right! Just get that ferry!"' },
  board_boarding:     { who: 'officer', situation: 'boarding your vessel', text: 'QPS: "Boarding! Boarding! Boarding!"' },
  board_deck:         { who: 'officer', situation: 'boarding your vessel', text: 'QPS: "Police! Get down on the deck!"' },
  board_everybody:    { who: 'officer', situation: 'boarding your vessel', text: 'QPS: "Everybody down! Police!"' },
  board_face_down:    { who: 'officer', situation: 'boarding your vessel', text: 'QPS: "On the deck! Face down! NOW!"' },
  arrest_hands_back:  { who: 'officer', situation: 'the arrest', text: 'QPS: "Hands behind your back!"' },
  arrest_ferry:       { who: 'officer', situation: 'the arrest', text: 'QPS: "You\'re under arrest. Stealing a ferry, for starters."' },
  arrest_dont_resist: { who: 'officer', situation: 'the arrest', text: 'QPS: "Don\'t resist! Don\'t resist!"' },
  arrest_its_a_ferry: { who: 'officer', situation: 'the arrest', text: 'QPS: "Mate. It\'s a FERRY. Where did you think you were going?"' },
  // ---- the police jet skis (2026-10-18; to be recorded: node tools/build_water_lines.mjs, then the pregen)
  radio_ski_launch:   { who: 'radio', situation: 'a police jet ski joins the chase', text: 'Police radio: "Jet ski unit launching. Coming up on him now."' },
  radio_ski_two:      { who: 'radio', situation: 'a police jet ski joins the chase', text: 'Water Police Ski Two (radio): "Ski Two, on his wash. Going alongside."' },
  radio_ski_flank:    { who: 'radio', situation: 'a police jet ski joins the chase', text: 'Police radio: "Ski units, stay on his flanks. Launches have the bow."' },
  ski_pull_over:      { who: 'officer', situation: 'a police jet ski rider alongside you, shouting across', text: 'QPS (on the jet ski): "Pull over! Pull over NOW!"' },
  ski_kill_it:        { who: 'officer', situation: 'a police jet ski rider alongside you, shouting across', text: 'QPS (on the jet ski): "Kill it! Kill the engine!"' },
  ski_going_round:    { who: 'officer', situation: 'a police jet ski rider alongside you, shouting across', text: 'QPS (on the jet ski): "Going round his bow!"' },
  ski_off_im_off:     { who: 'officer', situation: 'a police jet ski rider knocked off into the river', text: 'QPS (in the water): "I\'m off! I\'m off the ski!"' },
  ski_off_get_him:    { who: 'officer', situation: 'a police jet ski rider knocked off into the river', text: 'QPS (in the water): "He took me out! Get him!"' },
  // the end of it
  boarding_ferry:     { who: 'bust', situation: 'boarded: a stopped stolen ferry', text: 'The Water Police came alongside and boarded the CityCat.' },
  arrest_jetski:      { who: 'bust', situation: 'boarded: a stopped jet ski', text: 'The Water Police came alongside and pulled you off the jet ski.' },
  arrest_swimmer:     { who: 'bust', situation: 'picked up: a swimmer', text: 'The Water Police hauled you out of the river.' },
});
export const POLICE_GROUPS = Object.freeze({
  pa_ferry: ['pa_stop_vessel', 'pa_qps_stop', 'pa_not_licensed', 'pa_cut_engines', 'pa_hands_controls', 'pa_passengers', 'pa_pull_over', 'pa_final_warning'],
  pa_jetski: ['pa_jetski_stop', 'pa_jetski_kill', 'pa_jetski_police', 'pa_jetski_hands'],
  pa_swim: ['pa_swim_stay', 'pa_swim_hands', 'pa_swim_face'],
  radio_first: ['radio_en_route', 'radio_on_river', 'radio_stolen_cat', 'radio_unit_one'],
  radio_join: ['radio_second_unit', 'radio_cut_bow', 'radio_box_in', 'radio_two_joining', 'radio_three_scene'],
  officer_warn: ['officer_stop', 'officer_hands', 'officer_will_fire', 'officer_down_down', 'officer_stay_low'],
  officer_hold: ['officer_get_down', 'officer_dont_move', 'officer_hands_up', 'officer_no_muscle'],
  officer_reload: ['officer_reload', 'officer_changing', 'officer_out'],
  rammed_by_you: ['officer_ram_warn', 'narr_launch_spins', 'pa_ram_again', 'pa_assault'],
  // (the river voice pass: groups the code can call. officer_rammed / officer_overboard are line ids too: said by name
  //  they now pick one line of that kind)
  officer_rammed: ['officer_rammed', 'officer_brace', 'officer_hold_on'],
  officer_overboard: ['officer_overboard', 'officer_mob', 'officer_ring', 'officer_im_right'],
  officer_fire: ['officer_shots', 'officer_engaging', 'officer_contact'],
  officer_board: ['board_boarding', 'board_deck', 'board_everybody', 'board_face_down'],
  officer_arrest: ['arrest_hands_back', 'arrest_ferry', 'arrest_dont_resist', 'arrest_its_a_ferry'],
  pa_stopped: ['pa_alongside', 'pa_boarding', 'pa_engines_off'],
  pa_warning: ['pa_will_fire', 'pa_armed_final'],
  radio_chase: ['radio_across_bow', 'radio_port_quarter', 'radio_turning', 'radio_block_bend', 'radio_fifty_knots', 'radio_no_ramming', 'radio_pontoon', 'radio_lost_visual'],
  radio_rammed: ['radio_rammed', 'radio_officer_water'],
  radio_custody: ['radio_custody', 'radio_secured'],
  radio_lost: ['radio_lost_him', 'radio_no_sign'],
  // (the police jet skis)
  radio_skis: ['radio_ski_launch', 'radio_ski_two', 'radio_ski_flank'],
  officer_ski: ['ski_pull_over', 'ski_kill_it', 'ski_going_round'],
  officer_ski_off: ['ski_off_im_off', 'ski_off_get_him'],
});
/** the text of a line (or a group's random line) */
export function policeLine(idOrGroup) {
  const g = POLICE_GROUPS[idOrGroup], id = g ? g[Math.floor(Math.random() * g.length)] : idOrGroup;
  return POLICE_LINES[id] ? { id, ...POLICE_LINES[id] } : null;
}
/** say it: ctx.subtitle (and ctx.voice(id, line) when the voice pass provides a clip); radio lines to the scanner too */
export function policeSay(ctx, idOrGroup, o = {}) {
  const L = policeLine(idOrGroup);
  if (!L) return null;
  if (L.who === 'bust') return L;                        // (the bust screen shows it: src/crime.js bust)
  // (with the voice pass, ctx.voice plays the recorded line at the launch and the subtitle only shows it; without one
  //  an officer's shout is spoken through the subtitle as before)
  ctx.subtitle?.(L.text, o.secs ?? 2.6, o.speak ?? (L.who === 'officer' && !ctx.voice));
  if (L.who === 'radio') ctx.radio?.()?.scannerEvent?.(L.text);
  ctx.voice?.(L.id, L, o.place || null);
  return L;
}
