import { Block, Card, GameState, PlacementTarget, PlayerState } from './types';
import { getRankTier } from './progression';

export const MAX_BLOCKS = 10;
export const MAX_CARDS_PER_BLOCK = 3;
export const TARGET_SCORE = 50;
export const TURN_DURATION_MS = 15_000;

export function createDeck(rng: () => number = Math.random): Card[] {
  const deck: Card[] = [];
  for (let num = 0; num <= 9; num++) {
    for (let c = 0; c < 6; c++) deck.push({ id: `n_${num}_${c}_${Math.floor(rng() * 1e6)}`, type: 'number', value: num });
  }
  for (let c = 0; c < 6; c++) deck.push({ id: `m_2_${c}_${Math.floor(rng() * 1e6)}`, type: 'mult', value: 2 });
  for (let c = 0; c < 4; c++) deck.push({ id: `m_4_${c}_${Math.floor(rng() * 1e6)}`, type: 'mult', value: 4 });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function calculateBlockValue(block: Block): number {
  if (block.cards.length === 0) return 0;
  let multiplier = 1;
  let sum = 0;
  for (const card of block.cards) {
    if (card.type === 'mult') multiplier *= card.value;
    else sum += card.value;
  }
  return sum * multiplier;
}

export function calculateTableTotal(blocks: Block[]): number {
  return blocks.reduce((acc, b) => acc + calculateBlockValue(b), 0);
}

export function canPlaceOnBlock(block: Block, card: Card): boolean {
  if (card.type === 'mult' || block.cards.length >= MAX_CARDS_PER_BLOCK) return false;
  const numberCards = block.cards.filter((c) => c.type === 'number');
  if (numberCards.length === 0) return true;
  return numberCards[0].value === card.value;
}

export function getValidPlacements(blocks: Block[], card: Card): PlacementTarget[] {
  const targets: PlacementTarget[] = [];
  if (blocks.length < MAX_BLOCKS) targets.push({ kind: 'new' });
  if (card.type === 'number') {
    blocks.forEach((block, idx) => {
      if (canPlaceOnBlock(block, card)) targets.push({ kind: 'existing', blockIndex: idx });
    });
  }
  return targets;
}

const nextTurnIndex = (current: number) => (current + 1) % 4;
const makeEvent = (text: string, now: number) => ({ id: `${now}_${Math.random().toString(36).slice(2, 7)}`, text, timestamp: now });
const pickAutoTarget = (targets: PlacementTarget[]) => targets.find((t) => t.kind === 'new') ?? targets[0];

export function actionDrawCard(state: GameState, now: number = Date.now(), autoResolveChoice = false): GameState {
  if (state.status !== 'playing') return state;
  if (state.pendingCard) {
    if (autoResolveChoice) {
      const targets = getValidPlacements(state.blocks, state.pendingCard);
      return actionPlacePendingCard(state, pickAutoTarget(targets), now);
    }
    return state;
  }
  const deck = state.deck.length > 0 ? [...state.deck] : createDeck();
  const drawnCard = deck.shift()!;
  const validTargets = getValidPlacements(state.blocks, drawnCard);
  if (validTargets.length === 0) {
    deck.push(drawnCard);
    return collectTableBlocksInternal({ ...state, deck }, now, true);
  }
  if (autoResolveChoice || validTargets.length === 1) {
    return applyCardPlacement({ ...state, deck }, drawnCard, pickAutoTarget(validTargets), now);
  }
  return { ...state, deck, pendingCard: drawnCard, updatedAt: now };
}

export function actionPlacePendingCard(state: GameState, target: PlacementTarget, now: number = Date.now()): GameState {
  if (state.status !== 'playing' || !state.pendingCard) return state;
  const validTargets = getValidPlacements(state.blocks, state.pendingCard);
  const isValid = validTargets.some((t) => t.kind === target.kind && (t.kind === 'new' || (target.kind === 'existing' && t.blockIndex === target.blockIndex)));
  if (!isValid) return state;
  return applyCardPlacement(state, state.pendingCard, target, now);
}

function applyCardPlacement(state: GameState, card: Card, target: PlacementTarget, now: number): GameState {
  const blocks = state.blocks.map((b) => ({ ...b, cards: [...b.cards] }));
  if (target.kind === 'new') blocks.push({ id: `blk_${card.id}_${now}`, cards: [card] });
  else blocks[target.blockIndex].cards.push(card);
  return { ...state, blocks, pendingCard: null, turnIndex: nextTurnIndex(state.turnIndex), turnDeadline: now + TURN_DURATION_MS, updatedAt: now };
}

export function actionTakeTable(state: GameState, now: number = Date.now()): GameState {
  if (state.status !== 'playing' || state.pendingCard || state.blocks.length === 0) return state;
  return collectTableBlocksInternal(state, now, false);
}

function collectTableBlocksInternal(state: GameState, now: number, forcedBy11thBlock: boolean): GameState {
  const players = state.players.map((p) => ({ ...p, hand: [...p.hand] }));
  const activePlayer = players[state.turnIndex];
  const gainedPoints = calculateTableTotal(state.blocks);
  activePlayer.hand.push(...state.blocks.flatMap((b) => b.cards));
  activePlayer.total += gainedPoints;

  let status: GameState['status'] = 'playing';
  let winnerUid: string | null = null;
  let eventText = forcedBy11thBlock ? `${activePlayer.nickname} 11. blok zorunluluğuyla ortadakileri aldı` : `${activePlayer.nickname} ortadakileri aldı`;

  if (activePlayer.total === TARGET_SCORE) {
    status = 'finished';
    winnerUid = activePlayer.uid;
    eventText = `${activePlayer.nickname} tam 50 yaparak kazandı!`;
  } else if (activePlayer.total > TARGET_SCORE) {
    activePlayer.hand = [];
    activePlayer.total = 0;
    eventText = `${activePlayer.nickname} ortadakileri aldı ama 50'yi geçti!`;
  }

  return {
    ...state, status, winnerUid, players, blocks: [], pendingCard: null,
    turnIndex: status === 'finished' ? state.turnIndex : nextTurnIndex(state.turnIndex),
    turnDeadline: now + TURN_DURATION_MS, lastEvent: makeEvent(eventText, now), updatedAt: now,
  };
}

export const actionTimeout = (state: GameState, now: number = Date.now()) => state.status === 'playing' ? actionDrawCard(state, now, true) : state;

export function runBotTurn(state: GameState, now: number = Date.now(), rng: () => number = Math.random): GameState {
  if (state.status !== 'playing') return state;
  const bot: PlayerState = state.players[state.turnIndex];
  if (!bot?.isBot) return state;
  if (state.pendingCard) {
    const targets = getValidPlacements(state.blocks, state.pendingCard);
    return actionPlacePendingCard(state, chooseBestBotTarget(state.blocks, targets), now);
  }
  const tableTotal = calculateTableTotal(state.blocks);
  const projected = bot.total + tableTotal;
  const tier = getRankTier(bot.rp ?? state.avgRp ?? 0);
  const makeMistake = rng() < tier.botMistakeRate;

  const opponentNearWin = state.players.some((p) => p.uid !== bot.uid && p.total + tableTotal === TARGET_SCORE);
  if (state.blocks.length > 0) {
    if (opponentNearWin && projected < TARGET_SCORE && !makeMistake) return actionTakeTable(state, now);
    if (projected === TARGET_SCORE && !makeMistake) return actionTakeTable(state, now);
    if (projected < TARGET_SCORE && (projected >= 36 || state.blocks.length >= 7) && !makeMistake) return actionTakeTable(state, now);
    if (makeMistake && tableTotal > 0 && rng() < 0.35) return actionTakeTable(state, now);
  }
  const afterDraw = actionDrawCard(state, now, false);
  if (afterDraw.pendingCard) {
    const targets = getValidPlacements(afterDraw.blocks, afterDraw.pendingCard);
    return actionPlacePendingCard(afterDraw, chooseBestBotTarget(afterDraw.blocks, targets), now);
  }
  return afterDraw;
}

function chooseBestBotTarget(blocks: Block[], targets: PlacementTarget[]): PlacementTarget {
  const multTarget = targets.find((t) => t.kind === 'existing' && blocks[t.blockIndex].cards.some((c) => c.type === 'mult'));
  if (multTarget) return multTarget;
  return targets.find((t) => t.kind === 'existing') ?? targets[0];
}
