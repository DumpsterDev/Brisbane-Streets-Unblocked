// What gets said when the bin chickens go for your food (2026-10-23, the owner: "when you pick up a pie or food they try
// to snatch it from you ... Funny. Make audio for it with lines"). You (in your own voice: a man's or a woman's, by the
// player's body) yell at the bird winding up for a go, shoo it ("Hssshh! Shoo! Nick off!"), gloat when it misses, howl when it gets it and
// enjoy what's left when you eat it; the people about warn you, cheer a good block and laugh themselves silly when an
// ibis mugs you. Brisbane's names for them: bin chook, bin chicken, tip turkey, dumpster diver, flying rat.
//
// Each line is RECORDED in its own voice with its own emotion, intensity and delivery, exactly like the bull shark pass
// (src/water/shark_lines.js, data/shark_lines_2026.json): voice + emotion + delivery + text is the speech-cache key.
// The people about are ~70% Brisbane locals (the aus_* crowd cast) and ~30% visitors and newcomers in their own accents.
//
//   node tools/build_ibis_lines.mjs          -> data/ibis_lines_2026.json (every render)
//   python -m ai.tools.pregen_lines --only ibis --jobs 1 --rpm 20     records them (resumable)
//
// Until recorded a line plays as its subtitle with the game's usual fallback (src/audio.js say). Recorded lines are
// fetched on demand when they are said (src/voices.js: the static voice export), never preloaded.
//
// Use (src/wildlife/index.js):
//   const voice = createIbisVoice(ctx)           ctx: { subtitle, sfx }
//   voice.say(bank, { x, z | follow, female (the speaker's body; omit: anyone), food ('pie' | 'chips' | 'snag' |
//             'sandwich': food-named lines only for that food), key }) -> the line said, or null (cooling down)
//   voice.update(dt)                              the clock for the cooldowns (the game's frame clock dt)
// A shuffle-bag per bank, gender and food: every line once before any repeats, never the same one twice running.

// ---------------------------------------------------------------- how they sound
const YOU_M = 'aus_m_young_2', YOU_F = 'aus_f_young_3';           // (your voice: the player's body picks)
const YELL = 'yelling at an Australian white ibis lunging for the food in their hand, broad Brisbane';
const GLOAT = 'gloating at the ibis that just missed, food hugged to the chest, broad Brisbane';
const HOWL = 'outraged howl the instant a bin chicken snatches the food from their hand, broad Brisbane';
const LAUGH = 'a passer-by who just watched an ibis mug someone for their lunch';
const CROWD = 'a passer-by watching bin chickens hassle someone, over the top, expressive, broad Brisbane';
const SHOO = 'waving an arm at an ibis to shoo it off the food, a hissy shushing shoo, broad Brisbane';

// ---------------------------------------------------------------- the banks
// bank: { cat, who, emotion, intensity, delivery, range (m), prio (1 heard often .. 2 now and then), cd (s), when, path,
//   lines: [text | [text, { voice, emotion, intensity, delivery, who, food }]] }
export const IBIS_BANKS = {
  lunge: { cat: 'Bin chickens', who: 'You', emotion: 'alarmed', intensity: 0.95, range: 30, prio: 1, cd: 5,
    when: 'You are holding food and a bin chicken winds up for a lunge at it (the squawk, the neck pulled back): you see it coming.',
    path: 'src/wildlife/food.js onEvent windup -> ibisVoice.say("lunge")',
    lines: [
      ["Don't you even think about it!", { voice: YOU_M, delivery: `${YELL}: a warning through gritted teeth` }],
      ['Oi! Back off, ya bin chook!', { voice: YOU_M }],
      ['No! No! Get away from me pie!', { voice: YOU_M, food: 'pie', emotion: 'afraid' }],
      ['Here he comes, here he comes!', { voice: YOU_M, emotion: 'afraid', delivery: `${YELL}: rising panic, comedic` }],
      ["Mate, I can see ya! Don't!", { voice: YOU_M, emotion: 'annoyed' }],
      ['Shoo! Go on, shoo, ya tip turkey!', { voice: YOU_M, emotion: 'annoyed' }],
      ['Get your filthy beak outta here!', { voice: YOU_M, emotion: 'furious' }],
      ['Not the chips! Anything but the chips!', { voice: YOU_M, food: 'chips', emotion: 'afraid' }],
      ['Back! Back, ya feral!', { voice: YOU_F }],
      ["Don't you dare, ya bin chicken!", { voice: YOU_F, emotion: 'annoyed', delivery: `${YELL}: a warning, eyes narrowed` }],
      ['No, no, no! Not me pie!', { voice: YOU_F, food: 'pie', emotion: 'afraid' }],
      ["I see you! Don't even try it!", { voice: YOU_F, emotion: 'annoyed' }],
      ['Get away from me, ya dumpster diver!', { voice: YOU_F, emotion: 'furious' }],
      ["Oh no. Oh no, he's comin' in!", { voice: YOU_F, emotion: 'afraid', delivery: `${YELL}: rising panic, comedic` }],
      ['Shoo! Go find a bin, ya tip turkey!', { voice: YOU_F, emotion: 'annoyed' }],
      ['Hands off me snag!', { voice: YOU_F, food: 'snag' }],
    ] },
  shoo: { cat: 'Bin chickens', who: 'You', emotion: 'annoyed', intensity: 0.95, range: 30, prio: 1, cd: 1.4,
    when: 'You SHOO the bin chicken (I / the SHOO button): your free arm swats and waves at it, the food tucked away.',
    path: 'src/wildlife/food.js guard (SHOO) -> ibisVoice.say("shoo")',
    lines: [
      ['Hssshh! Ssshhh! Go on!', { voice: YOU_M, delivery: `${SHOO}: a long hissing shush through the teeth` }],
      ['Shoo! Shoo!', { voice: YOU_M }],
      ['Get outta here!', { voice: YOU_M, emotion: 'furious' }],
      ['Oi, nick off!', { voice: YOU_M }],
      ['Hesh! Hesh! Go on, git!', { voice: YOU_M, delivery: `${SHOO}: sharp hissing bursts, flapping an arm` }],
      ['Shoo, ya bin chook! Shoo!', { voice: YOU_M, emotion: 'furious' }],
      ['Go on, rack off!', { voice: YOU_M }],
      ['Ssssht! Back to ya bin!', { voice: YOU_M, delivery: `${SHOO}: a hissing shush, then a bark` }],
      ['Hssshh! Ssshhh! Go away!', { voice: YOU_F, delivery: `${SHOO}: a long hissing shush through the teeth` }],
      ['Shoo! Shoo! Shoo!', { voice: YOU_F }],
      ['Get outta here!', { voice: YOU_F, emotion: 'furious' }],
      ['Oi! Nick off!', { voice: YOU_F }],
      ['Hesh! Hesh! Git!', { voice: YOU_F, delivery: `${SHOO}: sharp hissing bursts, flapping an arm` }],
      ['Shoo, ya tip turkey!', { voice: YOU_F, emotion: 'furious' }],
      ['Go on, rack off!', { voice: YOU_F }],
      ['Ssssht! Not your lunch!', { voice: YOU_F, delivery: `${SHOO}: a hissing shush, then a bark` }],
    ] },
  guard: { cat: 'Bin chickens', who: 'You', emotion: 'triumphant', intensity: 0.9, range: 30, prio: 1, cd: 4,
    when: 'You shooed it off just in time (SHOO): the bin chicken\'s lunge missed and it flapped off squawking.',
    path: 'src/wildlife/food.js onEvent miss -> ibisVoice.say("guard")',
    lines: [
      ['Not today, ya bin chook!', { voice: YOU_M, delivery: `${GLOAT}: cocky and crystal clear, punching each word` }],
      ['Ha! Missed me, ya dumpster diver!', { voice: YOU_M }],
      ['Too slow, tip turkey!', { voice: YOU_M, emotion: 'teasing' }],
      ['Get stuffed, ya flying rat!', { voice: YOU_M, emotion: 'annoyed' }],
      ['Nice try, beaky!', { voice: YOU_M, emotion: 'teasing' }],
      ["You'll have to be quicker than that, mate!", { voice: YOU_M }],
      ['Back in ya bin, ya feral!', { voice: YOU_M, emotion: 'teasing' }],
      ['Mine! Get your own pie!', { voice: YOU_M, food: 'pie' }],
      ['Not today, ya bin chicken!', { voice: YOU_F, delivery: `${GLOAT}: cocky, laughing` }],
      ['Ha! Missed, ya tip turkey!', { voice: YOU_F }],
      ['Too slow, beaky!', { voice: YOU_F, emotion: 'teasing' }],
      ['Get stuffed, ya flying rat!', { voice: YOU_F, emotion: 'annoyed' }],
      ['Go on, get outta here!', { voice: YOU_F, emotion: 'annoyed' }],
      ['Nope! Not yours! Never yours!', { voice: YOU_F, emotion: 'teasing' }],
      ['Back in ya bin, ya dumpster diver!', { voice: YOU_F, emotion: 'teasing' }],
      ['These chips are MINE!', { voice: YOU_F, food: 'chips' }],
    ] },
  snatched: { cat: 'Bin chickens', who: 'You', emotion: 'furious', intensity: 1.0, range: 40, prio: 1, cd: 6,
    when: 'You were not quick enough: the bin chicken snatched the food right out of your hand and flew off with it.',
    path: 'src/wildlife/food.js onEvent snatch -> ibisVoice.say("snatched")',
    lines: [
      ['Me PIE!', { voice: YOU_M, food: 'pie', delivery: `${HOWL}: a long anguished wail` }],
      ['Me CHIPS!', { voice: YOU_M, food: 'chips', delivery: `${HOWL}: a long anguished wail` }],
      ['He took me snag! He took me SNAG!', { voice: YOU_M, food: 'snag' }],
      ['Me SANGA!', { voice: YOU_M, food: 'sandwich', delivery: `${HOWL}: a long anguished wail` }],
      ['Oi! Bring that back, ya thieving bin chook!', { voice: YOU_M }],
      ['Are you serious?! Right outta me hand!', { voice: YOU_M, emotion: 'shocked' }],
      ['Unbelievable. Mugged by a bin chicken.', { voice: YOU_M, emotion: 'deadpan', intensity: 0.8, delivery: 'flat, defeated disbelief, staring at an empty hand, comedic' }],
      ['Me PIE! Ya flamin\' tip turkey!', { voice: YOU_F, food: 'pie', delivery: `${HOWL}: a long anguished wail` }],
      ['No! Me CHIPS!', { voice: YOU_F, food: 'chips', delivery: `${HOWL}: a long anguished wail` }],
      ['That was me snag, ya feral!', { voice: YOU_F, food: 'snag' }],
      ['Me SANGA! Get back here!', { voice: YOU_F, food: 'sandwich' }],
      ['Oi! Give it back, ya flying rat!', { voice: YOU_F }],
      ['Did that just happen?! Right outta me hand!', { voice: YOU_F, emotion: 'shocked' }],
      ['Robbed. By a bin chicken. In broad daylight.', { voice: YOU_F, emotion: 'deadpan', intensity: 0.8, delivery: 'flat, defeated disbelief, staring at an empty hand, comedic' }],
    ] },
  ow: { cat: 'Bin chickens', who: 'You', emotion: 'pain', intensity: 0.95, range: 25, prio: 1, cd: 2.5,
    when: 'You did not shoo it in time: the bin chicken pecked your hand going for the food. It hurt.',
    path: 'src/wildlife/food.js onEvent peck -> ibisVoice.say("ow")',
    lines: [
      ['OW!', { voice: YOU_M, delivery: 'a sharp yelp of pain, a bird just pecked his hand hard, broad Brisbane' }],
      ['Ow! Ya little mongrel!', { voice: YOU_M, delivery: 'a yelp of pain then furious, shaking his stung hand, broad Brisbane' }],
      ['OWW! It bit me!', { voice: YOU_M, emotion: 'shocked', delivery: 'a pained yelp, outraged disbelief, broad Brisbane' }],
      ['Argh! Me hand!', { voice: YOU_M, delivery: 'a pained yelp, clutching his hand, broad Brisbane' }],
      ['Ow, ow, OW! Get off!', { voice: YOU_M, delivery: 'yelping in pain and swatting, broad Brisbane' }],
      ['OW!', { voice: YOU_F, delivery: 'a sharp yelp of pain, a bird just pecked her hand hard, broad Brisbane' }],
      ['Ow! Ya feral thing!', { voice: YOU_F, delivery: 'a yelp of pain then furious, shaking her stung hand, broad Brisbane' }],
      ['OWW! It pecked me!', { voice: YOU_F, emotion: 'shocked', delivery: 'a pained yelp, outraged disbelief, broad Brisbane' }],
      ['Ah! Me fingers!', { voice: YOU_F, delivery: 'a pained yelp, clutching her hand, broad Brisbane' }],
      ['Ow! Stop it! Get away!', { voice: YOU_F, delivery: 'yelping in pain and swatting, broad Brisbane' }],
    ] },
  eat: { cat: 'Bin chickens', who: 'You', emotion: 'happy', intensity: 0.75, range: 20, prio: 2, cd: 20,
    when: 'You ate your food before the bin chickens could get it.',
    path: 'src/wildlife/food.js eaten -> ibisVoice.say("eat")',
    lines: [
      ['Mmm. Worth the fight, that.', { voice: YOU_M, delivery: 'mouth full, smug and satisfied, broad Brisbane' }],
      ['In me belly before the chooks get it.', { voice: YOU_M, emotion: 'teasing', delivery: 'mouth full, pleased with himself' }],
      ['Eat your heart out, tip turkeys.', { voice: YOU_M, emotion: 'teasing', delivery: 'mouth full, to the circling birds, smug' }],
      ['Oh, that is a good pie.', { voice: YOU_F, food: 'pie', delivery: 'mouth full, blissful, broad Brisbane' }],
      ['Ha. Too late, bin chooks.', { voice: YOU_F, emotion: 'teasing', delivery: 'mouth full, to the circling birds, smug' }],
      ['Mmm. Victory tastes like tomato sauce.', { voice: YOU_F, delivery: 'mouth full, smug and satisfied' }],
    ] },
  laugh: { cat: 'Bin chickens', emotion: 'laughing', intensity: 1.0, range: 45, prio: 1, cd: 8,
    when: 'A passer-by saw a bin chicken snatch your food out of your hand: they lose it.',
    path: 'src/wildlife/food.js onEvent snatch -> ibisVoice.say("laugh", { a passer-by })',
    lines: [
      ['HAHAHA! Done over by a bin chicken!', { voice: 'aus_m_mid_5', delivery: `${LAUGH}: wheezing with laughter, broad Brisbane` }],
      ['Oh my God, it took the whole thing! Hahaha!', { voice: 'aus_f_mid_6', delivery: `${LAUGH}: shrieking with laughter` }],
      ['Never turn ya back on a tip turkey.', { voice: 'aus_m_old_3', emotion: 'teasing', intensity: 0.8, delivery: 'a weathered old Brisbane local chuckling, gravelly, wise' }],
      ["I'm cryin'! Mugged by an ibis!", { voice: 'aus_f_young_2', delivery: `${LAUGH}: crying with laughter` }],
      ['Bin chook one, you nil!', { voice: 'aus_m_young_3', emotion: 'teasing', delivery: `${LAUGH}: cheeky, commentating like the footy` }],
      ['Serves ya right, eatin\' out in the open like that.', { voice: 'aus_f_old_2', emotion: 'teasing', intensity: 0.8, delivery: 'a nan tutting and chuckling, broad Queensland' }],
      ['Should\'ve held on tighter, champ!', { voice: 'aus_m_mid_8', emotion: 'teasing', delivery: `${LAUGH}: cackling` }],
      ['Classic. Absolute classic. Welcome to Brisbane.', { voice: 'aus_f_mid_11', emotion: 'teasing', intensity: 0.85, delivery: `${LAUGH}: dry, amused, broad Brisbane` }],
      ['Dude! That bird just straight up robbed you!', { voice: 'tourist_us_m', delivery: `${LAUGH}: an American tourist, delighted, howling` }],
      ["Oh, that's brilliant. The bird's had your lunch!", { voice: 'tourist_uk_f', delivery: `${LAUGH}: an English backpacker, giggling` }],
      ['The bird took it! So fast! Hahaha!', { voice: 'v26_intl_kr_f', delivery: `${LAUGH}: a newcomer to Brisbane in her own Korean accent, amazed and giggling` }],
      ['No way! The bird stole your food! Hahaha!', { voice: 'v26_intl_co_m', delivery: `${LAUGH}: a newcomer to Brisbane in his own Colombian accent, cracking up` }],
    ] },
  cheer: { cat: 'Bin chickens', emotion: 'excited', intensity: 0.85, range: 35, prio: 2, cd: 14,
    when: 'A passer-by saw you shoo the bin chicken off just in time, and it miss: they cheer, or join in the shooing.',
    path: 'src/wildlife/food.js onEvent miss -> ibisVoice.say("cheer", { a passer-by })',
    lines: [
      ['Ooh! Blocked! Good on ya!', { voice: 'aus_m_mid_2', delivery: 'a passer-by cheering like it was a footy tackle, broad Brisbane' }],
      ["Yes! Don't let it have it!", { voice: 'aus_f_mid_2', delivery: 'a passer-by cheering, fist pump' }],
      ["That's it! Keep it covered!", { voice: 'aus_m_old', delivery: 'an old bloke on a bench, coaching, gravelly' }],
      ['Go on, give it a serve!', { voice: 'aus_f_young_4', delivery: 'a passer-by egging you on, laughing' }],
      ['Well defended! Bravo!', { voice: 'tourist_uk_m', delivery: 'an English backpacker, clapping, delighted' }],
      ['Wow, good save!', { voice: 'v26_intl_vn_f', delivery: 'a newcomer to Brisbane in her own Vietnamese accent, impressed, laughing' }],
      ['Shoo! Go on, shoo, ya feral!', { voice: 'aus_f_mid_7', emotion: 'annoyed', delivery: 'a passer-by joining in, flapping her hands at the bird, broad Brisbane' }],
      ['Hssshh! Nick off, ya bin chook!', { voice: 'aus_m_mid_9', emotion: 'annoyed', delivery: 'a passer-by joining in the shooing, a hissing shush, broad Brisbane' }],
    ] },
  warn: { cat: 'Bin chickens', emotion: 'teasing', intensity: 0.8, range: 35, prio: 2, cd: 30,
    when: 'You picked up food with bin chickens about, and they are closing in on you.',
    path: 'src/wildlife/food.js onEvent notice -> ibisVoice.say("warn", { a passer-by })',
    lines: [
      ['Watch ya lunch, mate, the bin chooks have spotted ya!', { voice: 'aus_f_mid_9', delivery: 'a passer-by calling out a friendly warning, broad Brisbane' }],
      ["Wouldn't eat that out here, mate. Not with them around.", { voice: 'aus_m_old_4', emotion: 'deadpan', delivery: 'a weary old local shaking his head, broad Queensland' }],
      ['Uh oh. Dumpster divers at six o\'clock!', { voice: 'aus_m_young', delivery: 'a passer-by pointing, gleeful' }],
      ["Hold it tight! They're cheeky buggers, these ones.", { voice: 'aus_f_old_3', emotion: 'stressed', delivery: 'a nan, motherly and urgent' }],
      ['Um... are those birds stalking you?', { voice: 'tourist_us_f', emotion: 'curious', delivery: 'an American tourist, baffled, half laughing' }],
      ['Careful, my friend! The birds want your food!', { voice: 'v26_intl_ar_m', emotion: 'stressed', delivery: 'a newcomer to Brisbane in his own Egyptian accent, friendly warning' }],
    ] },
  // ------------------------------------------------ the crowd's running commentary (2026-10-24, the owner: "people around
  // you comment ... funny, exaggerated, expressive Aussie lines"): the people about look over, point, laugh and clap
  by_circle: { cat: 'Bin chickens', emotion: 'teasing', intensity: 0.9, range: 35, prio: 2, cd: 25,
    when: "A passer-by sees the bin chickens circling you and your food, closing in like sharks.",
    path: 'src/wildlife/food.js onEvent approach -> ibisVoice.say("by_circle", { a passer-by, pointing })',
    lines: [
      ["Ohhh, they're circlin' ya like sharks, mate!", { voice: 'aus_m_mid_3', delivery: `${CROWD}: pointing, gleeful, drawn-out` }],
      ["Look at 'em! Like a pack of feathery hyenas!", { voice: 'aus_f_mid_3', delivery: `${CROWD}: pointing, cackling` }],
      ["You're surrounded, champ! It's an ambush!", { voice: 'aus_m_young_4', delivery: `${CROWD}: mock-dramatic, like a war movie` }],
      ["Strewth! There's more bin chooks than at the tip!", { voice: 'aus_m_old', delivery: `${CROWD}: an old bloke, gravelly, amazed` }],
      ["Oh, they've got the look, love. They've got the look!", { voice: 'aus_f_old', delivery: `${CROWD}: a nan, dramatic whisper rising to a squeal` }],
      ["That's not a flock, that's a gang!", { voice: 'aus_m_mid_6', delivery: `${CROWD}: pointing, laughing` }],
      ["They're casin' the joint! Look at 'em!", { voice: 'aus_f_mid_8', delivery: `${CROWD}: delighted, conspiratorial` }],
      ["Mate, they've got you on the menu now!", { voice: 'aus_m_mid_7', delivery: `${CROWD}: cheeky, loud` }],
      ["Here come the boys! Hide the lunch!", { voice: 'aus_f_young', delivery: `${CROWD}: squealing, half laughing` }],
      ["Uh oh. That one's got a plan. I can see it in his eyes!", { voice: 'aus_m_mid_4', delivery: `${CROWD}: mock-serious, then laughing` }],
      ["They smell the sauce! They always smell the sauce!", { voice: 'aus_f_mid_10', delivery: `${CROWD}: over the top, waving her arms` }],
      ["You're dead meat, mate! Well, your lunch is!", { voice: 'aus_m_young', delivery: `${CROWD}: cracking himself up` }],
      ["Oh, this is gonna be good. Somebody film this!", { voice: 'aus_f_mid_12', delivery: `${CROWD}: thrilled, grabbing her phone` }],
      ["Bin chook convention, and you brought the catering!", { voice: 'aus_m_mid_8', delivery: `${CROWD}: laughing` }],
      ["Run, mate! Don't look 'em in the eye!", { voice: 'aus_f_young_4', delivery: `${CROWD}: mock-panicked, laughing` }],
      ["Oh my gosh, they are hunting you!", { voice: 'tourist_us_f', delivery: 'an American tourist, delighted and horrified, pointing' }],
      ["I say, those birds look positively criminal.", { voice: 'tourist_uk_m', delivery: 'an English backpacker, posh, amused, pointing' }],
      ["Why are the birds walking around you like that?", { voice: 'v26_intl_kr_f', delivery: 'a newcomer to Brisbane in her own Korean accent, baffled, giggling' }],
      ["Excuse me, why do these birds look so angry?", { voice: 'v26_intl_vn_m', delivery: 'a newcomer to Brisbane in his own Vietnamese accent, wide-eyed, laughing' }],
      ["Ay, so many birds! They want your food!", { voice: 'v26_intl_co_f', delivery: 'a newcomer to Brisbane in her own Colombian accent, pointing, giggling' }],
      ["Mate, it's like a nature documentary, innit!", { voice: 'tourist_uk_f', delivery: 'an English backpacker, narrating in a hushed nature-documentary voice' }],
    ] },
  by_lunge: { cat: 'Bin chickens', emotion: 'excited', intensity: 1.0, range: 40, prio: 1, cd: 12,
    when: "A passer-by sees a bin chicken lunge at your food: they shriek, point, and lose their minds.",
    path: 'src/wildlife/food.js onEvent lunge -> ibisVoice.say("by_lunge", { a passer-by, pointing })',
    lines: [
      ["Ohhh! He's goin' for it! He's goin' for it!", { voice: 'aus_m_mid_2', delivery: `${CROWD}: commentating like the last minute of a grand final` }],
      ["Look out! LOOK OUT!", { voice: 'aus_f_mid_5', delivery: `${CROWD}: shrieking, hands over her mouth` }],
      ["Watch the beak, mate! Watch the beak!", { voice: 'aus_m_mid_9', delivery: `${CROWD}: yelling, pointing frantically` }],
      ["That bird's got more front than a rich man's shop window!", { voice: 'aus_f_mid_7', delivery: `${CROWD}: outraged and delighted` }],
      ["Cheeky little mongrel! Did you see that?", { voice: 'aus_m_old_2', delivery: `${CROWD}: an old bloke, gravelly, slapping his knee` }],
      ["Hit the deck! Incoming!", { voice: 'aus_m_young_3', delivery: `${CROWD}: mock army yell, laughing` }],
      ["Oh, he's a kamikaze, that one!", { voice: 'aus_f_old_2', delivery: `${CROWD}: a nan, gasping then chuckling` }],
      ["Strike one! He'll be back, mate, he'll be back!", { voice: 'aus_m_mid_5', delivery: `${CROWD}: commentating, breathless` }],
      ["Oh my God, the neck on him! Look at the neck!", { voice: 'aus_f_mid_13', delivery: `${CROWD}: screaming with laughter` }],
      ["He's not even scared of ya! Not even a little bit!", { voice: 'aus_m_mid_6', delivery: `${CROWD}: incredulous, howling` }],
      ["Protect the pie! PROTECT THE PIE!", { voice: 'aus_f_young_2', food: 'pie', delivery: `${CROWD}: shrieking like a footy fan` }],
      ["Hold onto those chips like your life depends on it!", { voice: 'aus_m_mid', food: 'chips', delivery: `${CROWD}: yelling, half laughing` }],
      ["Ooh, that was close! I felt that from here!", { voice: 'aus_f_mid_14', delivery: `${CROWD}: wincing, laughing` }],
      ["Go on, swing at him! Give him the old one-two!", { voice: 'aus_m_mid_4', delivery: `${CROWD}: shadow-boxing, egging you on` }],
      ["Bloody hell, he's like a heat-seeking missile!", { voice: 'aus_m_old_3', delivery: `${CROWD}: gravelly, astonished` }],
      ["Duck, love! Duck! Well, not duck. Ibis!", { voice: 'aus_f_old_3', delivery: `${CROWD}: a flustered nan, then laughing at herself` }],
      ["Whoa! Dude, that bird is not playing!", { voice: 'tourist_us_m', delivery: 'an American tourist, shocked, laughing' }],
      ["Oh no! The bird attacks! So brave!", { voice: 'v26_intl_co_m', delivery: 'a newcomer to Brisbane in his own Colombian accent, thrilled' }],
      ["Oh my God! Did that bird just try to fight you?", { voice: 'tourist_us_f', delivery: 'an American tourist, shrieking with laughter' }],
      ["Careful! Careful! He is coming again!", { voice: 'v26_intl_vn_m', delivery: 'a newcomer to Brisbane in his own Vietnamese accent, alarmed, laughing' }],
      ["Ya salam, the bird is crazy! Hold it, hold it!", { voice: 'v26_intl_ar_f', delivery: 'a newcomer to Brisbane in her own Egyptian accent, laughing, pointing' }],
    ] },
  by_snatch: { cat: 'Bin chickens', emotion: 'laughing', intensity: 1.0, range: 45, prio: 1, cd: 8,
    when: "A passer-by sees a bin chicken snatch your food clean out of your hand: they howl, point and clap.",
    path: 'src/wildlife/food.js onEvent snatch -> ibisVoice.say("by_snatch", { a passer-by, laughing })',
    lines: [
      ["HAHAHA! Daylight robbery! Absolute daylight robbery!", { voice: 'aus_m_mid_3', delivery: `${LAUGH}: roaring, slapping his thigh, broad Brisbane` }],
      ["Oh, he's NICKED it! He's nicked the lot!", { voice: 'aus_f_mid_4', delivery: `${LAUGH}: shrieking, broad Brisbane` }],
      ["You've been done like a dinner, mate! Hahaha!", { voice: 'aus_m_mid_7', delivery: `${LAUGH}: howling, broad Brisbane` }],
      ["Ten outta ten for the bird! Zero for you, love!", { voice: 'aus_f_mid_11', delivery: `${LAUGH}: holding up imaginary scorecards` }],
      ["Gone! Like a shot! Never seen anything like it!", { voice: 'aus_m_old_4', delivery: `${LAUGH}: an old bloke wheezing` }],
      ["I can't breathe! He took it right outta your hand!", { voice: 'aus_f_young', delivery: `${LAUGH}: crying with laughter, gasping` }],
      ["That's goin' straight on the socials, mate. Sorry!", { voice: 'aus_m_young_4', delivery: `${LAUGH}: phone up, not sorry at all` }],
      ["Ohhh, the disrespect! The absolute disrespect!", { voice: 'aus_f_mid_9', delivery: `${LAUGH}: hands on her head, howling` }],
      ["He's off like a bride's nightie with your lunch!", { voice: 'aus_m_mid_8', delivery: `${LAUGH}: cackling, broad Brisbane` }],
      ["Mugged! In broad daylight! By a chook!", { voice: 'aus_f_old', delivery: `${LAUGH}: a nan in hysterics` }],
      ["Should've eaten it faster, champ. Rookie mistake!", { voice: 'aus_m_mid_2', delivery: `${LAUGH}: smug, clapping` }],
      ["That bin chicken's eatin' better than me today!", { voice: 'aus_f_mid_6', delivery: `${LAUGH}: wheezing` }],
      ["Lunch is served! Table for one bin chook!", { voice: 'aus_m_young', delivery: `${LAUGH}: posh waiter voice, then cracking up` }],
      ["Flat out like a lizard drinkin', and he still got ya!", { voice: 'aus_m_old', delivery: `${LAUGH}: an old bloke, gravelly chuckle` }],
      ["Oh, he's proud of himself! Look at him strut!", { voice: 'aus_f_mid_2', delivery: `${LAUGH}: pointing at the bird, giggling` }],
      ["Bro! You just got robbed by a bird! Ha!", { voice: 'tourist_us_m', delivery: `${LAUGH}: an American tourist, loud and clear, a short bark of a laugh at the end` }],
      ["Oh dear. Oh, that's tragic. Hahaha!", { voice: 'tourist_uk_f', delivery: `${LAUGH}: an English backpacker, trying not to laugh and failing` }],
      ["The bird is the winner! Hahaha!", { voice: 'v26_intl_vn_f', delivery: `${LAUGH}: a newcomer to Brisbane in her own Vietnamese accent, clapping` }],
      ["Ay, no! The bird took everything!", { voice: 'v26_intl_co_f', delivery: 'a passer-by who just watched an ibis mug someone for their lunch: a newcomer in her own Colombian accent, cracking up' }],
      ["Oh, mate, that's bloody tragic, that is!", { voice: 'tourist_uk_m', delivery: 'a passer-by who just watched an ibis mug someone for their lunch: an English backpacker, howling' }],
    ] },
  by_fight: { cat: 'Bin chickens', emotion: 'excited', intensity: 0.95, range: 40, prio: 2, cd: 10,
    when: "A passer-by watches you swat, flap and fight the bin chickens off (or run from them): they cheer, clap and commentate.",
    path: 'src/wildlife/food.js guard (SHOO) / onEvent chase -> ibisVoice.say("by_fight", { a passer-by, clapping })',
    lines: [
      ["Go on! Give 'im what for!", { voice: 'aus_m_mid_5', delivery: `${CROWD}: fist pumping, roaring` }],
      ["Look at you go! Windmill of fury!", { voice: 'aus_f_mid_3', delivery: `${CROWD}: clapping, laughing` }],
      ["It's like the State of Origin out here!", { voice: 'aus_m_mid_9', delivery: `${CROWD}: commentating, thrilled` }],
      ["Flap harder! Flap like you mean it!", { voice: 'aus_f_young_2', delivery: `${CROWD}: cheering, cracking up` }],
      ["Ding ding ding! Round two, folks!", { voice: 'aus_m_young_3', delivery: `${CROWD}: boxing announcer voice` }],
      ["Ooh, you're fightin' dirty now, love!", { voice: 'aus_f_old_2', delivery: `${CROWD}: a nan, thrilled` }],
      ["Mate, you look like a windmill in a cyclone!", { voice: 'aus_m_mid_6', delivery: `${CROWD}: howling with laughter` }],
      ["That's it! Show 'em who's boss!", { voice: 'aus_f_mid_8', delivery: `${CROWD}: clapping, cheering` }],
      ["Run! Run for your lunch! Hahaha!", { voice: 'aus_m_mid', delivery: `${CROWD}: laughing, pointing as you leg it` }],
      ["Somebody call the RSPCA! For the human!", { voice: 'aus_f_mid_12', delivery: `${CROWD}: shrieking with laughter` }],
      ["Back in my day we'd just throw a thong at 'em!", { voice: 'aus_m_old_2', delivery: `${CROWD}: an old bloke, gravelly, nostalgic` }],
      ["Fair dinkum, this is better than the telly!", { voice: 'aus_f_old_3', delivery: `${CROWD}: a nan, clapping` }],
      ["Hssshh! Go on, nick off! We're with ya, mate!", { voice: 'aus_m_mid_3', delivery: `${CROWD}: joining in, hissing and flapping` }],
      ["Go on, shoo! Go home, ya ferals!", { voice: 'aus_f_mid_10', delivery: `${CROWD}: joining in the shooing, laughing` }],
      ["It's the chicken dance! Hahaha!", { voice: 'aus_m_young', delivery: `${CROWD}: pointing at your flapping arm, howling` }],
      ["Ten bucks on the bird. Sorry, love!", { voice: 'aus_f_mid_14', delivery: `${CROWD}: cheeky, laughing` }],
      ["Go! Go! Kick its feathery butt!", { voice: 'tourist_us_f', delivery: 'an American tourist, cheering wildly' }],
      ["Bravo! Fight for your lunch!", { voice: 'v26_intl_ar_m', delivery: 'a newcomer to Brisbane in his own Egyptian accent, clapping, laughing' }],
      ["Yes! Fight! Fight the bird!", { voice: 'v26_intl_ar_f', delivery: 'a newcomer to Brisbane in her own Egyptian accent, cheering, clapping' }],
      ["This is the best thing I have seen in Australia!", { voice: 'tourist_uk_f', delivery: 'an English backpacker, delighted, clapping' }],
    ] },
  by_eat: { cat: 'Bin chickens', emotion: 'teasing', intensity: 0.9, range: 35, prio: 2, cd: 15,
    when: "A passer-by watches you scoff the food right in front of the bin chickens: they cheer, applaud, or call it cruel.",
    path: 'src/wildlife/food.js eaten -> ibisVoice.say("by_eat", { a passer-by, clapping })',
    lines: [
      ["Ohhh, right in front of him! Savage!", { voice: 'aus_m_mid_4', delivery: `${CROWD}: delighted, hands on head` }],
      ["That's cold, mate. Stone cold. I love it!", { voice: 'aus_f_mid_5', delivery: `${CROWD}: slow clapping, laughing` }],
      ["Get it into ya, mate! Get it into ya!", { voice: 'aus_m_mid_7', delivery: `${CROWD}: a pub chant, each word shouted clear and separate` }],
      ["Look at his face! The bird's absolutely gutted!", { voice: 'aus_f_young_4', delivery: `${CROWD}: pointing at the bird, howling` }],
      ["Scoffed it! Like a seagull at Sandgate!", { voice: 'aus_m_old_3', delivery: `${CROWD}: gravelly chuckle` }],
      ["Oh, eatin' it to spite 'em. Good on ya, love!", { voice: 'aus_f_old', delivery: `${CROWD}: a nan, approving` }],
      ["Chew it! Chew it up!", { voice: 'aus_m_young_4', delivery: `${CROWD}: egging them on, each word clear, clapping on the beat` }],
      ["That's the fastest pie I've ever seen go down!", { voice: 'aus_f_mid_13', food: 'pie', delivery: `${CROWD}: amazed, laughing` }],
      ["Whole thing! In one go! Legend!", { voice: 'aus_m_mid_8', delivery: `${CROWD}: cheering` }],
      ["That bin chook just watched his dreams die.", { voice: 'aus_f_mid_11', delivery: `${CROWD}: dry, deadpan, then a snort of laughter` }],
      ["Victory lunch! Hahaha! Take that, ya feral!", { voice: 'aus_m_mid_2', delivery: `${CROWD}: cheering at the birds` }],
      ["Don't choke now, that'd be embarrassin'!", { voice: 'aus_f_mid_7', delivery: `${CROWD}: teasing, laughing` }],
      ["Eatin' like it's the last feed on earth!", { voice: 'aus_m_old_4', delivery: `${CROWD}: an old bloke, amused` }],
      ["Ooh, lickin' the fingers at 'em! Brutal!", { voice: 'aus_f_mid_9', delivery: `${CROWD}: squealing with laughter` }],
      ["Human wins! Human wins! Bin chooks nil!", { voice: 'aus_m_mid_9', delivery: `${CROWD}: commentating, triumphant` }],
      ["Wow. You just ate that out of spite. Respect.", { voice: 'tourist_us_f', delivery: 'an American tourist, slow clapping, impressed' }],
      ["Well played. Well played indeed.", { voice: 'tourist_uk_m', delivery: 'an English backpacker, posh, applauding' }],
      ["Yes! You win! Very good!", { voice: 'v26_intl_kr_f', delivery: 'a newcomer to Brisbane in her own Korean accent, clapping, giggling' }],
      ["Ha! In his face! Very good, my friend!", { voice: 'v26_intl_vn_m', delivery: 'a newcomer to Brisbane in his own Vietnamese accent, laughing, clapping' }],
      ["Dude, that's legendary. Eat it, eat it!", { voice: 'tourist_us_m', delivery: 'an American tourist, cheering' }],
    ] },
};

// ---------------------------------------------------------------- the lines, flattened (id: '<bank>.<n>')
const isF = v => /_f(_|\d|$)/.test(v);
const label = v => (/^aus_m_old|^aus_f_old/.test(v) ? (isF(v) ? 'Old lady' : 'Old bloke') : isF(v) ? 'Woman' : 'Bloke');
export const IBIS_LINES = {};
const BYBANK = {};
for (const [bank, B] of Object.entries(IBIS_BANKS)) {
  BYBANK[bank] = B.lines.map((x, i) => {
    const [text, o = {}] = Array.isArray(x) ? x : [x];
    const v = o.voice || B.voice || 'aus_m_mid';
    const L = { id: `${bank}.${i + 1}`, bank, text, who: o.who || B.who || label(v), voices: [v], emotion: o.emotion || B.emotion || 'neutral',
      intensity: o.intensity ?? B.intensity ?? 0.8, delivery: o.delivery ?? B.delivery ?? (B.who === 'You' ? (bank === 'guard' ? GLOAT : bank === 'snatched' ? HOWL : YELL) : LAUGH),
      range: o.range ?? B.range ?? 30, cat: B.cat, situation: B.when, path: B.path, prio: B.prio || 2, food: o.food || null, you: B.who === 'You' };
    IBIS_LINES[L.id] = L;
    return L;
  });
}
export const IBIS_YOU = { male: YOU_M, female: YOU_F };

/** the voices of the food snatch: see the header */
export function createIbisVoice(ctx) {
  let clock = 0, last = -1e9;
  const next = {};                         // bank -> clock when it may speak again
  const bags = {};                         // bank|gender|food -> ids left in this round
  const lastId = {};
  const stats = { said: 0, voiced: 0, cooled: 0, byBank: {} };
  const GAP = 1.6;                         // s between any two of these lines
  function pick(bank, female, food) {
    const pool = BYBANK[bank]; if (!pool) return null;
    const key = bank + '|' + (female == null ? 'a' : female ? 'f' : 'm') + '|' + (food || '-');
    let cand = pool.filter(L => !L.food || L.food === food);
    if (female != null) { const g = cand.filter(L => isF(L.voices[0]) === !!female); if (g.length) cand = g; }
    if (!cand.length) return null;
    let bag = bags[key];
    if (!bag || !bag.length) {             // a new round, shuffled; not the one just said first
      bag = bags[key] = cand.map(L => L.id);
      for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = bag[i]; bag[i] = bag[j]; bag[j] = t; }
      if (bag.length > 1 && bag[bag.length - 1] === lastId[bank]) { const t = bag[0]; bag[0] = bag[bag.length - 1]; bag[bag.length - 1] = t; }
    }
    const id = bag.pop();
    lastId[bank] = id;
    return IBIS_LINES[id];
  }
  function can(bank) { return !!IBIS_BANKS[bank] && clock >= (next[bank] ?? -1e9) && clock - last >= (bank === 'snatched' || bank === 'guard' || bank === 'shoo' || bank === 'ow' ? 0.3 : GAP); }   // (the payoff cuts in)
  function say(bank, o = {}) {
    const B = IBIS_BANKS[bank]; if (!B) return null;
    if (!can(bank)) { stats.cooled++; return null; }
    const L = pick(bank, o.female, o.food);
    if (!L) return null;
    next[bank] = clock + (B.cd || 6); last = clock;
    stats.said++; stats.byBank[bank] = (stats.byBank[bank] || 0) + 1;
    const p = o.follow ? o.follow() : o.x != null ? { x: o.x, z: o.z } : null;
    const secs = Math.min(4.2, Math.max(1.6, 1.0 + L.text.length * 0.055));
    ctx.subtitle?.(L.you ? `"${L.text}"` : `${L.who}: "${L.text}"`, secs, false, null, { key: 'ibis:' + (o.key || bank) });
    const sfx = ctx.sfx;
    if (sfx?.say) {
      stats.voiced++;
      const voice = L.voices[0];
      sfx.say(L.text, { voice, emotion: L.emotion, intensity: L.intensity, delivery: L.delivery, who: L.who, range: L.range, shout: L.range > 30,
        key: 'ibis:' + (o.key || L.who.toLowerCase()), ...(p ? { x: p.x, z: p.z, ...(Number.isFinite(p.y) ? { y: p.y } : {}) } : {}), ...(o.follow ? { follow: o.follow } : {}),
        alog: { who: L.who, voice_id: voice, category: L.cat, situation: L.bank, id: 'ibis:' + L.id } });
    }
    return L;
  }
  return {
    say, can, stats,
    update(dt) { clock += dt; },
    reset() { for (const k in next) delete next[k]; last = -1e9; },
    get clock() { return clock; },
  };
}
