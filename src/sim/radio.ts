// Bot radio chatter: operators talking over the frames' radio links, in their
// faction's voice. Driven by the sim's events (kills, deaths, sprees, the
// overshield, the score), rate-limited so it stays flavour rather than spam, and
// deterministic: it has its own seeded Rng and never touches the fight.

import { Rng } from './rng.ts';
import type { GameEvent, Player, World } from './world.ts';

export type Cue =
  | 'start'
  | 'kill'
  | 'headshot'
  | 'spine'
  | 'multi'
  | 'spree'
  | 'endSpree'
  | 'payback'
  | 'firstBlood'
  | 'death'
  | 'fall'
  | 'suicide'
  | 'shield'
  | 'lowHealth'
  | 'lead'
  | 'behind'
  | 'finalMinute'
  | 'win'
  | 'lose'
  | 'taunted'
  | 'mateSpree'
  | 'enemySpree';

/**
 * Line pools, [Union (Local 9), Company (Cassius Ore)]. `{them}` is the other
 * frame involved (victim, killer, or the teammate on a spree), `{n}` a number.
 */
export const LINES: Record<Cue, [string[], string[]]> = {
  start: [
    [
      'Morning, crew. Same shift, different day.',
      "Clock in, Local 9. Let's earn the overtime.",
      'Helmets on. Not that it helps.',
      'Who brought the coffee? Nobody? Typical.',
      'Remember: they own the frames, we own the colony.',
      'Shift starts now. Nobody gets scrapped before lunch.',
      'Solidarity, people. And aim for the logos.',
    ],
    [
      "Good morning, assets. Today's target: one hundred percent compliance.",
      'Reminder: frames are company property. Please return them intact.',
      'Safety briefing: do not stand in front of the Hydra. End of briefing.',
      "Let's circle back on that colony, team.",
      'This shift is being recorded for quality assurance.',
      'Productivity targets are on the board. Hit them. Literally.',
      'Please report any union activity to your line manager.',
    ],
  ],
  kill: [
    [
      'Scratch one suit.',
      "That's {them} off the payroll.",
      'Clocked out, {them}.',
      'Tell your manager about that one, {them}.',
      'Sent {them} back to head office.',
      "One less company frame. Paint's cheaper than plating.",
      'Union rates, {them}. Pay up.',
      'Down tools, {them}.',
      "That's what we call a work stoppage.",
    ],
    [
      'Incident logged.',
      'Asset {them} has been decommissioned.',
      'Contract terminated, {them}.',
      'Efficiency improved by one unit.',
      'Unauthorised operator removed from the premises.',
      'Your grievance has been noted, {them}. And denied.',
      'Please collect your belongings at the gate, {them}.',
      'Headcount reduced.',
      'Downsizing complete.',
    ],
  ],
  spine: [
    [
      'Cut your cord, {them}. Shift over.',
      "Snuck up behind {them}. Old union trick.",
      'Spine cut. Clock out, {them}.',
      'Never turn your back on the night crew.',
    ],
    [
      'Uplink terminated from the rear. Very efficient.',
      'Severance processed, {them}.',
      "{them}'s contract has been cut. From behind, per policy.",
      'Rear-access maintenance complete.',
    ],
  ],
  headshot: [
    [
      'Right in the logo.',
      'Popped the optics clean off.',
      "Blind as a middle manager now, {them}.",
      "Optics out. That'll be in the quarterly report.",
      'Shot the camera right off its shoulders.',
    ],
    [
      "Optics popped. Logging it under 'sensor damage'.",
      'Precision work. Bill it as overtime.',
      'Optics disabled. Warranty void.',
      'Clean shot. That goes on my review.',
      "Visual inspection failed, {them}.",
    ],
  ],
  multi: [
    [
      'Two for one! Bulk discount!',
      "That's a whole department gone.",
      "Stacking 'em like ore crates.",
      'Did you see that? Somebody saw that, right?',
    ],
    ['Multiple incidents logged. Paperwork pending.', 'Batch processing complete.', 'Synergy.', 'Two-for-one restructuring.'],
  ],
  spree: [
    ['I\'m on a roll. Somebody write this down.', "{n} down. I'm owed a bonus.", 'Running a double shift over here.', "Keep 'em coming, I'm on the clock anyway."],
    ['{n} units processed. Exceeding quota.', 'Productivity at {n}. Please note it in my file.', "I'd like to discuss a raise after this.", 'Target exceeded. Requesting additional targets.'],
  ],
  endSpree: [
    ["Spree's over, {them}. Shift's done.", 'Lockout, tagout, {them}.', "And that's the end of your little productivity drive.", 'Somebody had to clock {them} out.'],
    ['Your unauthorised streak has been terminated, {them}.', 'Lockout, tagout. Hazard isolated.', 'Disruption contained.', 'Strike broken.'],
  ],
  payback: [
    ["That's for earlier, {them}.", 'Grievance settled.', "Told you I'd file a complaint, {them}.", 'Payback. With interest.'],
    ['Following up on our earlier conversation, {them}.', 'Escalated. Resolved.', 'Per my last kill, {them}.', 'Retaliation complete. HR has been informed.'],
  ],
  firstBlood: [
    ["First oil's ours!", 'First one of the shift. Ring the bell.'],
    ['First incident of the shift. Logged.', 'First quota unit delivered.'],
  ],
  death: [
    [
      "Frame's scrap. Walking back to the bay.",
      'Lost my frame. Somebody sign the sheet.',
      'I felt that one in my wallet.',
      'Ow. Well, the frame said ow.',
      "Link's gone. Tell my locker I loved it.",
      'Re-tethering. Save me a seat.',
      "Good thing it's company property.",
      'That one was a loaner anyway.',
    ],
    [
      'Asset lost. Filing form 27-B.',
      "Frame destroyed. I assume that's coming out of my wages.",
      'Link severed. Requesting a replacement frame through the proper channels.',
      'Incident logged. Against me, this time.',
      'That will be discussed at my performance review.',
      'Re-tethering. Please hold.',
      'Damage exceeded tolerance. Escalating.',
    ],
  ],
  fall: [
    ['Who rigged this catwalk? Oh. We did.', "Gravity's not in the union. Should be.", 'Took the express route down.'],
    ['Fall-protection harness was not issued. Incident logged.', 'That edge was not adequately signposted.', 'Gravity has been added to the risk register.'],
  ],
  suicide: [
    ["Don't put that in the newsletter.", 'Nobody saw that. Right?', "Hydra's got a kick. Noted."],
    ["Self-inflicted. Please don't tell Legal.", 'That was a training exercise.', 'Workplace accident. Logging it myself.'],
  ],
  shield: [
    ['Got the overshield. Come and get it.', "Overshield's on. Feeling bulletproof. Mostly.", 'Shiny new shield, courtesy of the Company.'],
    ['Overshield acquired. Liability reduced.', 'Overshield secured. Company asset protected.', 'Shield active. Risk assessment updated.'],
  ],
  lowHealth: [
    ['Running on fumes here.', "Frame's held together with tape and hope.", 'Taking a beating. Need a medkit, any colour.', "Integrity {n}. I've had worse Mondays.", 'Leaking hydraulics. Cover me.'],
    [
      'Integrity at {n} percent. Requesting a safety review.',
      'Frame integrity below tolerance. Requesting support.',
      'I am currently experiencing a hull breach.',
      'Damage report: considerable. Assistance: required.',
    ],
  ],
  lead: [
    ["We're up! Keep pushing!", "Lead's ours. Don't get cocky.", "That's how a union does it."],
    ['We are ahead of projections.', 'Lead secured. Shareholders will be pleased.', 'Market share restored.'],
  ],
  behind: [
    ["They've pulled ahead. Shift up, crew.", "We're behind. Time to earn the hazard pay.", 'Come on, Local 9. Strike back.'],
    ['We are behind target. Unacceptable.', 'The union has the lead. This is a teachable moment.', 'Falling behind quota. Pick it up, assets.'],
  ],
  finalMinute: [
    ['Last minute! Make it count!', 'Final minute. Nobody leaves early.', 'One minute to the whistle!'],
    ['Final minute. Close out the quarter strong.', 'Sixty seconds. Maximise output.', 'One minute remaining. No overtime will be paid.'],
  ],
  win: [
    ["Colony's ours. Drinks at the canteen!", "That's a win for the working frame!", 'Local 9! Local 9!', 'Tell head office they can keep the overtime.'],
    ['Colony secured. Dividends incoming.', 'Excellent work. Pizza party in the break room.', 'Another successful quarter for Cassius Ore.', 'Union activity suppressed. Back to work.'],
  ],
  lose: [
    ["We'll get 'em next shift.", 'Rough shift. Same time tomorrow.', 'They won the round, not the colony.'],
    ['Unacceptable. There will be a meeting.', "We will be reviewing everyone's performance.", 'Losses noted. Bonuses withheld.'],
  ],
  taunted: [
    ['Tell it to the grievance committee.', 'Big talk from a rented frame.', 'Enjoy it. Your contract is up next quarter.', "You'll be back in my sights, {them}.", 'Write it on your timesheet.'],
    ['Your remarks have been forwarded to HR.', 'Noted. Disciplinary action pending.', 'Please keep comms professional.', 'I will remember that at your exit interview.', "Your union card won't protect you next time, {them}."],
  ],
  mateSpree: [
    ["{them}'s on fire! Somebody get the extinguisher.", 'Go on, {them}! First round is on me.', "{them}'s carrying the whole shift."],
    ['{them} is exceeding expectations.', 'Outstanding work, {them}. Expect a certificate.', '{them} is on track for Employee of the Month.'],
  ],
  enemySpree: [
    ['Somebody stop {them}!', '{them} is running riot. Group up!', "Watch out for {them}. That one's got quota fever."],
    ['{them} is disrupting operations. Neutralise.', 'Priority target: {them}. Engage.', '{them} has become a liability. Correct that.'],
  ],
};

/** Chance a trigger makes someone talk, and whether it may cut the queue. */
const CHANCE: Record<Cue, number> = {
  start: 1,
  kill: 0.16,
  headshot: 0.3,
  spine: 0.6,
  multi: 0.7,
  spree: 0.7,
  endSpree: 0.7,
  payback: 0.35,
  firstBlood: 0.6,
  death: 0.1,
  fall: 0.5,
  suicide: 0.7,
  shield: 0.45,
  lowHealth: 0.2,
  lead: 0.7,
  behind: 0.4,
  finalMinute: 1,
  win: 1,
  lose: 1,
  taunted: 0.45,
  mateSpree: 0.35,
  enemySpree: 0.35,
};
const URGENT: ReadonlySet<Cue> = new Set<Cue>(['spree', 'endSpree', 'win', 'lose', 'finalMinute', 'taunted']);
/** Cues that taunt the other frame, which may answer back. */
const TAUNTS: ReadonlySet<Cue> = new Set<Cue>(['kill', 'headshot', 'spine', 'endSpree', 'payback']);

/** Seconds between any two lines (urgent lines wait less), and per speaker. */
export const RADIO_GAP = 7;
export const RADIO_GAP_URGENT = 2.5;
export const RADIO_SPEAKER_GAP = 20;
/** A queued line older than this is stale and dropped. */
const STALE = 4;

interface Pending {
  at: number;
  p: number;
  cue: Cue;
  them: number;
  n: number;
}

export class Radio {
  private rng: Rng;
  private queue: Pending[] = [];
  private lastT = -99;
  private lastBy = new Map<number, number>();
  private recent = new Map<string, number[]>();
  private lowWarned = new Set<number>();
  private started = false;
  private ended = false;

  constructor(seed: number) {
    this.rng = new Rng((seed * 104729 + 7) >>> 0);
  }

  /** Read this tick's events, maybe queue lines, and say the ones that are due. */
  process(w: World): void {
    if (!this.started) {
      this.started = true;
      for (const t of [0, 1]) {
        const p = this.someBot(w, t, -1);
        if (p) this.push(w, p.id, 'start', -1, 0, 0.6 + t * 2.2 + this.rng.next());
      }
    }
    for (const e of w.events) this.react(w, e);
    this.deliver(w);
  }

  private react(w: World, e: GameEvent): void {
    switch (e.type) {
      case 'kill': {
        const v = w.players[e.victim];
        const k = e.killer >= 0 ? w.players[e.killer] : null;
        this.lowWarned.delete(e.victim);
        // Cut down by a base turret: nothing to say about it.
        if (e.weapon === 'turret') break;
        if (!k || k === v) {
          this.maybe(w, v, e.weapon === 'fall' ? 'fall' : 'suicide', -1, 0);
        } else {
          if (e.weapon === 'fall') this.maybe(w, v, 'fall', k.id, 0);
          else this.maybe(w, v, 'death', k.id, 0, 0.8);
          this.maybe(w, k, e.weapon === 'spine' ? 'spine' : e.head ? 'headshot' : 'kill', v.id, 0, 0.4);
        }
        break;
      }
      case 'feat': {
        const p = w.players[e.p];
        if (e.feat === 'spree') {
          this.maybe(w, p, 'spree', -1, e.n, 0.5);
          // Somebody else notices too: a teammate cheers, an enemy calls it out.
          const mate = this.someBot(w, p.team, p.id);
          if (mate) this.maybe(w, mate, 'mateSpree', p.id, e.n, 2.5);
          const foe = this.someBot(w, 1 - p.team, -1);
          if (foe) this.maybe(w, foe, 'enemySpree', p.id, e.n, 4);
        } else if (e.feat === 'endSpree') this.maybe(w, p, 'endSpree', e.other, e.n, 0.5);
        else if (e.feat === 'payback') this.maybe(w, p, 'payback', e.other, 0, 0.5);
        else if (e.feat === 'multi' && (e.n >= 3 || this.rng.chance(0.5))) this.maybe(w, p, 'multi', -1, e.n, 0.6);
        else if (e.feat === 'firstBlood') this.maybe(w, p, 'firstBlood', -1, 0, 0.6);
        break;
      }
      case 'announce': {
        if (e.what === 'lead') {
          const up = this.someBot(w, e.team, -1);
          if (up) this.maybe(w, up, 'lead', -1, 0, 0.8);
          const down = this.someBot(w, 1 - e.team, -1);
          if (down) this.maybe(w, down, 'behind', -1, 0, 2.5);
        } else if (e.what === 'finalMinute') {
          for (const t of [0, 1]) {
            const p = this.someBot(w, t, -1);
            if (p) this.maybe(w, p, 'finalMinute', -1, 0, 0.8 + t * 1.6);
          }
        }
        break;
      }
      case 'pickup':
        if (e.kind === 'shield') this.maybe(w, w.players[e.p], 'shield', -1, 0, 0.3);
        break;
      case 'hit': {
        const v = w.players[e.victim];
        if (v.alive && v.health < 30 && !this.lowWarned.has(v.id)) {
          this.lowWarned.add(v.id);
          this.maybe(w, v, 'lowHealth', -1, Math.max(1, Math.ceil(v.health)), 0.2);
        }
        break;
      }
      case 'spawn':
        this.lowWarned.delete(e.p);
        break;
      case 'matchEnd': {
        if (this.ended) break;
        this.ended = true;
        for (const t of [0, 1]) {
          const p = this.someBot(w, t, -1);
          if (!p) continue;
          const cue: Cue = e.winner < 0 ? 'lose' : e.winner === t ? 'win' : 'lose';
          this.push(w, p.id, cue, -1, 0, 1.2 + (e.winner === t ? 0 : 2.4));
        }
        break;
      }
      default:
        break;
    }
  }

  /** A random bot on a team, not `not`; null if none. */
  private someBot(w: World, team: number, not: number): Player | null {
    const c = w.players.filter((p) => p.bot && p.team === team && p.id !== not);
    return c.length ? this.rng.pick(c) : null;
  }

  private maybe(w: World, p: Player, cue: Cue, them: number, n: number, delay = 0.3): void {
    if (!p.bot || !this.rng.chance(CHANCE[cue])) return;
    this.push(w, p.id, cue, them, n, delay + this.rng.next() * 0.6);
  }

  private push(w: World, p: number, cue: Cue, them: number, n: number, delay: number): void {
    this.queue.push({ at: w.time + delay, p, cue, them, n });
  }

  private deliver(w: World): void {
    if (!this.queue.length) return;
    const now = w.time;
    this.queue = this.queue.filter((q) => now - q.at < STALE);
    for (let i = 0; i < this.queue.length; i++) {
      const q = this.queue[i];
      if (q.at > now) continue;
      const urgent = URGENT.has(q.cue);
      if (now - this.lastT < (urgent ? RADIO_GAP_URGENT : RADIO_GAP)) continue;
      const exempt = q.cue === 'start' || q.cue === 'win' || q.cue === 'lose';
      if (!exempt && now - (this.lastBy.get(q.p) ?? -99) < RADIO_SPEAKER_GAP * (urgent ? 0.4 : 1)) continue;
      this.queue.splice(i, 1);
      this.say(w, q);
      return; // one line per tick at most
    }
  }

  private say(w: World, q: Pending): void {
    const p = w.players[q.p];
    const pool = LINES[q.cue][p.team];
    const key = `${q.cue}${p.team}`;
    const used = this.recent.get(key) ?? [];
    // Don't repeat a line until most of its pool has had a turn.
    let i = this.rng.int(pool.length);
    for (let tries = 0; tries < 8 && used.includes(i); tries++) i = this.rng.int(pool.length);
    used.push(i);
    while (used.length > Math.floor(pool.length / 2)) used.shift();
    this.recent.set(key, used);
    const them = q.them >= 0 ? w.players[q.them] : null;
    const text = pool[i].replace('{them}', them ? callName(them, p) : 'them').replace('{n}', String(q.n));
    this.lastT = w.time;
    this.lastBy.set(p.id, w.time);
    w.events.push({ type: 'radio', p: p.id, text });
    // A taunt aimed at a bot may get an answer.
    if (them && them.bot && them.team !== p.team && TAUNTS.has(q.cue) && /\{them\}/.test(pool[i])) {
      this.maybe(w, them, 'taunted', p.id, 0, 1.4);
    }
  }
}

/** What `speaker` calls frame `p` over the radio (humans have no callsign yet). */
export function callName(p: Player, speaker: Player): string {
  if (p.bot || p.name !== 'You') return p.name;
  if (p.team === speaker.team) return p.team === 0 ? 'rookie' : 'new hire';
  return p.team === 0 ? 'agitator' : 'suit';
}
