import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ensureAnonymousAuth } from './firebase';
import { calculateBlockValue, calculateTableTotal, canPlaceOnBlock, getValidPlacements, MAX_BLOCKS } from './game/gameEngine';
import { LangCode, LANGUAGES, STORE_PRODUCTS, TRANSLATIONS } from './game/i18n';
import { ACHIEVEMENTS, BOARD_THEMES, getLevelInfo, getRankTier } from './game/progression';
import { Card, GameState, UserProfile } from './game/types';
import {
  executeGameMove, fetchGlobalLeaderboard, joinMatchmakingQueue, leaveMatchmakingQueue,
  loadOrCreateUserProfile, openRewardChest, pingGamePresence, purchaseStoreProduct, recordMatchOutcome,
  selectActiveTheme, sendQueueHeartbeat, subscribeGame, subscribeQueue, tryStartMatch, updateUserNickname
} from './services/gameService';
import { soundFx } from './services/soundFx';

type Screen = 'home' | 'waiting' | 'game';
type LobbyTab = 'play' | 'chests' | 'shop' | 'rank' | 'badges';
const formatCard = (card: Card) => (card.type === 'mult' ? `×${card.value}` : `${card.value}`);

function getCardColorClass(card: Card): string {
  if (card.type === 'mult') return card.value === 4 ? 'c-x4' : 'c-x2';
  if (card.value <= 3) return 'c-low';
  if (card.value <= 6) return 'c-mid';
  return 'c-high';
}

export default function App() {
  const [lang, setLang] = useState<LangCode>(() => (localStorage.getItem('elli_lang') as LangCode) || 'tr');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [uid, setUid] = useState<string | null>(null);
  const [nickname, setNickname] = useState<string>(() => localStorage.getItem('elli_nick') || 'Kaptan50');
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [screen, setScreen] = useState<Screen>('home');
  const [lobbyTab, setLobbyTab] = useState<LobbyTab>('play');
  const [showRules, setShowRules] = useState(false);

  const [queueCount, setQueueCount] = useState(1);
  const [waitSeconds, setWaitSeconds] = useState(15);
  const [gameId, setGameId] = useState<string | null>(null);
  const [game, setGame] = useState<GameState | null>(null);
  const [turnSecondsLeft, setTurnSecondsLeft] = useState(15);

  const [toastText, setToastText] = useState<string | null>(null);
  const [floatingPopup, setFloatingPopup] = useState<{ id: number; text: string; bust?: boolean } | null>(null);
  const [lastShownEventId, setLastShownEventId] = useState<string | null>(null);
  const [chestReward, setChestReward] = useState<string | null>(null);
  const [leaderboard, setLeaderboard] = useState<UserProfile[]>([]);
  const [matchResultSummary, setMatchResultSummary] = useState<{ rpDelta: number; xpDelta: number; newBadges: string[] } | null>(null);

  const prevTotalRef = useRef<number>(0);
  const prevBlockCountRef = useRef<number>(0);
  const recordedGameIdRef = useRef<string | null>(null);

  const t = TRANSLATIONS[lang] ?? TRANSLATIONS.tr;
  const activeLangObj = LANGUAGES.find((l) => l.code === lang) ?? LANGUAGES[0];

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('dir', activeLangObj.dir);
    localStorage.setItem('elli_lang', lang);
  }, [theme, lang, activeLangObj.dir]);

  useEffect(() => {
    ensureAnonymousAuth().then(async (userId) => {
      setUid(userId);
      const prof = await loadOrCreateUserProfile(userId, localStorage.getItem('elli_nick') || 'Oyuncu');
      setProfile(prof);
      if (prof.nickname) setNickname(prof.nickname);
    });
  }, []);

  useEffect(() => {
    if (screen === 'home' && lobbyTab === 'rank') {
      fetchGlobalLeaderboard().then(setLeaderboard).catch(() => {});
    }
  }, [screen, lobbyTab]);

  useEffect(() => {
    if (screen !== 'waiting' || !uid) return;
    setWaitSeconds(15);
    const unsubQueue = subscribeQueue(uid, (count, assignedGameId) => {
      setQueueCount(count);
      if (assignedGameId) {
        soundFx.playCollect();
        leaveMatchmakingQueue(uid);
        setGameId(assignedGameId);
        setScreen('game');
      } else if (count >= 4) {
        tryStartMatch(uid, false, true);
      }
    });
    const hbTimer = setInterval(() => sendQueueHeartbeat(uid), 12_000);
    const countdownTimer = setInterval(() => {
      setWaitSeconds((prev) => {
        const next = prev - 1;
        if (next === 8) tryStartMatch(uid, false, false);
        if (next <= 0) {
          tryStartMatch(uid, true, false);
          return 0;
        }
        return next;
      });
    }, 1000);
    return () => { unsubQueue(); clearInterval(hbTimer); clearInterval(countdownTimer); };
  }, [screen, uid]);

  useEffect(() => {
    if (screen !== 'game' || !gameId) return;
    return subscribeGame(gameId, (g) => {
      setGame(g);

      const totalCardsOnBoard = g.blocks.reduce((acc, b) => acc + b.cards.length, 0);
      if (totalCardsOnBoard > prevBlockCountRef.current) soundFx.playPlace();
      prevBlockCountRef.current = totalCardsOnBoard;

      const myData = g.players.find((p) => p.uid === uid);
      if (myData) {
        const diff = myData.total - prevTotalRef.current;
        if (diff > 0) {
          soundFx.playCollect();
          setFloatingPopup({ id: Date.now(), text: `+${diff}` });
        } else if (prevTotalRef.current > 0 && myData.total === 0) {
          soundFx.playBust();
          setFloatingPopup({ id: Date.now(), text: '> 50! (0)', bust: true });
        }
        prevTotalRef.current = myData.total;
      }

      if (g.status === 'finished' && uid && recordedGameIdRef.current !== g.id) {
        recordedGameIdRef.current = g.id;
        soundFx.playWin();
        recordMatchOutcome(uid, g).then((res) => {
          if (res) {
            setProfile(res.profile);
            setMatchResultSummary({ rpDelta: res.rpDelta, xpDelta: res.xpDelta, newBadges: res.newBadges });
          }
        });
      }

      if (g.lastEvent && g.lastEvent.id !== lastShownEventId) {
        setLastShownEventId(g.lastEvent.id);
        setToastText(g.lastEvent.text);
      }
    });
  }, [screen, gameId, uid, lastShownEventId]);

  useEffect(() => {
    if (!toastText) return;
    const timer = setTimeout(() => setToastText(null), 3500);
    return () => clearTimeout(timer);
  }, [toastText]);

  useEffect(() => {
    if (!floatingPopup) return;
    const timer = setTimeout(() => setFloatingPopup(null), 1300);
    return () => clearTimeout(timer);
  }, [floatingPopup]);

  useEffect(() => {
    if (screen !== 'game' || !gameId || !uid || game?.status !== 'playing') return;
    pingGamePresence(gameId, uid);
    const timer = setInterval(() => pingGamePresence(gameId, uid), 12_000);
    return () => clearInterval(timer);
  }, [screen, gameId, uid, game?.status]);

  useEffect(() => {
    if (screen !== 'game' || !game || !gameId || !uid || game.status !== 'playing') return;
    const currentPlayer = game.players[game.turnIndex];
    let botTimer: ReturnType<typeof setTimeout> | undefined;
    if (currentPlayer?.isBot) botTimer = setTimeout(() => executeGameMove(gameId, uid, { type: 'TIMEOUT_OR_BOT' }), 1100);
    const tick = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((game.turnDeadline - Date.now()) / 1000));
      setTurnSecondsLeft(remaining);
      if (remaining === 0) executeGameMove(gameId, uid, { type: 'TIMEOUT_OR_BOT' });
    }, 300);
    return () => { if (botTimer) clearTimeout(botTimer); clearInterval(tick); };
  }, [screen, game, gameId, uid]);

  const handleFindGame = async () => {
    const clean = nickname.trim();
    if (clean.length < 2 || !uid || !profile) return;
    soundFx.playFlip();
    localStorage.setItem('elli_nick', clean);
    await updateUserNickname(uid, clean);
    const updatedProf = { ...profile, nickname: clean };
    setProfile(updatedProf);
    prevTotalRef.current = 0;
    prevBlockCountRef.current = 0;
    setMatchResultSummary(null);
    await joinMatchmakingQueue(updatedProf);
    setScreen('waiting');
  };

  const handleOpenChest = async () => {
    if (!uid) return;
    soundFx.playWin();
    const res = await openRewardChest(uid);
    if (res) {
      setProfile(res.profile);
      setChestReward(res.rewardLabel);
    }
  };

  const me = useMemo(() => game?.players.find((p) => p.uid === uid) ?? null, [game, uid]);
  const isMyTurn = Boolean(game && game.status === 'playing' && uid && game.players[game.turnIndex]?.uid === uid);
  const validTargets = useMemo(() => (!game?.pendingCard || !isMyTurn ? [] : getValidPlacements(game.blocks, game.pendingCard)), [game, isMyTurn]);
  const canOpenNewBlock = validTargets.some((target) => target.kind === 'new');
  const tableTotal = useMemo(() => (game ? calculateTableTotal(game.blocks) : 0), [game]);

  const rankTier = useMemo(() => getRankTier(profile?.rp ?? 0), [profile?.rp]);
  const levelInfo = useMemo(() => getLevelInfo(profile?.xp ?? 0), [profile?.xp]);
  const boardThemeClass = profile?.activeTheme && profile.activeTheme !== 'default' ? `theme-${profile.activeTheme}` : '';

  return (
    <div className={`mobile-shell ${boardThemeClass}`}>
      {toastText && <div className="toast-banner">{toastText}</div>}
      {floatingPopup && (
        <div key={floatingPopup.id} className={`floating-score ${floatingPopup.bust ? 'bust' : ''}`}>
          {floatingPopup.text}
        </div>
      )}

      {game?.status === 'finished' && (
        <div className="confetti-layer">
          {Array.from({ length: 28 }, (_, i) => (
            <div
              key={i}
              className="confetti-piece"
              style={{
                left: `${(i * 37) % 100}%`,
                background: ['#fbbf24', '#ec4899', '#3b82f6', '#10b981', '#a855f7'][i % 5],
                animationDelay: `${(i % 7) * 0.25}s`,
              }}
            />
          ))}
        </div>
      )}

      <header className="top-bar">
        <span className="brand">ELLİ 50 ⚡</span>
        <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <select className="lang-select" value={lang} onChange={(e) => setLang(e.target.value as LangCode)} aria-label="Language">
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>{l.flag} {l.code.toUpperCase()}</option>
            ))}
          </select>
          {screen === 'home' && <button className="icon-btn" onClick={() => setShowRules((v) => !v)}>{showRules ? t.close : `📜 ${t.rules}`}</button>}
          <button className="icon-btn" onClick={() => setTheme((th) => (th === 'dark' ? 'light' : 'dark'))}>{theme === 'dark' ? '☀️' : '🌙'}</button>
        </div>
      </header>

      {screen === 'home' && profile && (
        <div className="profile-banner">
          <div>
            <div style={{ fontSize: 13, fontWeight: 900 }}>{t.level} {levelInfo.level} <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>({levelInfo.currentLevelXp}/250 XP)</span></div>
            <div className="progress-track" style={{ width: 120, height: 6, marginTop: 4 }}>
              <div className="progress-fill" style={{ width: `${levelInfo.progressPct}%` }} />
            </div>
          </div>
          <div className="rank-badge" style={{ color: rankTier.color }}>
            <span>{rankTier.icon}</span>
            <span>{rankTier.name} • {profile.rp} RP</span>
          </div>
        </div>
      )}

      {screen === 'home' && (
        <>
          {lobbyTab === 'play' && (
            <main style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1, justifyContent: 'center' }}>
              <div className="panel" style={{ textAlign: 'center' }}>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginBottom: 12 }}>
                  <div className="hero-card c-x4" style={{ width: 48, height: 64, fontSize: 20, transform: 'rotate(-8deg)' }}>×4</div>
                  <div className="hero-card c-high" style={{ width: 52, height: 68, fontSize: 22 }}>9</div>
                  <div className="hero-card c-mid" style={{ width: 48, height: 64, fontSize: 20, transform: 'rotate(8deg)' }}>50</div>
                </div>
                <label style={{ fontWeight: 900, fontSize: 13, display: 'block', textAlign: 'start' }}>{t.playerName}</label>
                <input className="input-lg" maxLength={16} placeholder="Kaptan50" value={nickname} onChange={(e) => setNickname(e.target.value)} />
                <button className="btn-primary" style={{ marginTop: 12 }} disabled={!uid || nickname.trim().length < 2} onClick={handleFindGame}>
                  ⚔️ {t.findMatch}
                </button>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 8, fontWeight: 700 }}>
                  {rankTier.icon} {rankTier.name} ({t.matchHint})
                </div>
              </div>

              {showRules && (
                <div className="panel" style={{ fontSize: 12, lineHeight: 1.5 }}>
                  <strong>{t.rules}</strong>
                  <ul style={{ paddingInlineStart: 16, marginTop: 4 }}>
                    <li>{t.rule1}</li>
                    <li>{t.rule2}</li>
                    <li>{t.rule3}</li>
                    <li>{t.rule4}</li>
                  </ul>
                </div>
              )}
            </main>
          )}

          {lobbyTab === 'chests' && profile && (
            <main style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, overflowY: 'auto' }}>
              <div className="panel" style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 13, fontWeight: 900, color: 'var(--highlight)' }}>🎁 {t.chestTitle}</div>
                <div className="chest-box">🧰</div>
                <div style={{ fontSize: 14, fontWeight: 800 }}>{t.chestsAvail}: <span style={{ color: '#fbbf24' }}>{profile.chestsAvailable}</span></div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', margin: '4px 0 10px' }}>{t.chestDesc}</div>
                <button className="btn-accent" disabled={profile.chestsAvailable <= 0} onClick={handleOpenChest}>
                  {profile.chestsAvailable > 0 ? `✨ ${t.openChest}` : t.waitChest}
                </button>
                {chestReward && (
                  <div style={{ marginTop: 10, padding: 8, borderRadius: 10, background: 'rgba(251,191,36,0.2)', fontWeight: 900, color: '#fbbf24', fontSize: 14 }}>
                    {chestReward}
                  </div>
                )}
              </div>

              <div className="panel">
                <div style={{ fontSize: 13, fontWeight: 900 }}>🎨 {t.themesTitle}</div>
                <div className="theme-grid">
                  {BOARD_THEMES.map((item) => {
                    const unlocked = profile.unlockedThemes.includes(item.id);
                    const selected = profile.activeTheme === item.id;
                    return (
                      <button
                        key={item.id}
                        className={`theme-card ${selected ? 'selected' : ''} ${!unlocked ? 'locked' : ''}`}
                        style={{ background: item.preview }}
                        onClick={async () => {
                          if (!unlocked || !uid) return;
                          soundFx.playFlip();
                          await selectActiveTheme(uid, item.id);
                          setProfile({ ...profile, activeTheme: item.id });
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 900 }}>{unlocked ? (selected ? '✅ ' : '') : '🔒 '}{item.name}</div>
                        <div style={{ fontSize: 10, opacity: 0.8, marginTop: 2 }}>{item.rarity}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </main>
          )}

          {lobbyTab === 'shop' && profile && (
            <main className="panel" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 9 }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 900, color: 'var(--highlight)' }}>🛒 {t.shopTitle}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{t.shopSub}</div>
              </div>
              {STORE_PRODUCTS.map((prod) => {
                const alreadyOwned = Boolean(prod.themeId && !prod.chestsGrant && profile.unlockedThemes.includes(prod.themeId));
                return (
                  <div key={prod.sku} className="shop-item">
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      <span style={{ fontSize: 28 }}>{prod.icon}</span>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 900 }}>{prod.title[lang]}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{prod.desc[lang]}</div>
                      </div>
                    </div>
                    <button
                      className="btn-buy"
                      disabled={alreadyOwned}
                      onClick={async () => {
                        if (!uid || alreadyOwned) return;
                        soundFx.playWin();
                        const nextProf = await purchaseStoreProduct(uid, prod.sku, prod.themeId, prod.chestsGrant);
                        if (nextProf) {
                          setProfile(nextProf);
                          setToastText(`✅ ${t.purchaseSuccess}`);
                        }
                      }}
                    >
                      {alreadyOwned ? t.owned : prod.priceDisplay[lang]}
                    </button>
                  </div>
                );
              })}
            </main>
          )}

          {lobbyTab === 'rank' && (
            <main className="panel" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 14, fontWeight: 900, marginBottom: 4 }}>🌍 {t.globalTop}</div>
              {leaderboard.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t.loading}</div>
              ) : (
                leaderboard.map((item, i) => {
                  const tier = getRankTier(item.rp ?? 0);
                  const lv = getLevelInfo(item.xp ?? 0).level;
                  return (
                    <div key={item.uid} className={`leader-row ${item.uid === uid ? 'me' : ''}`}>
                      <span>#{i + 1} {item.nickname} <span style={{ fontSize: 10, opacity: 0.75 }}>Lv.{lv}</span></span>
                      <span style={{ color: tier.color }}>{tier.icon} {item.rp} RP</span>
                    </div>
                  );
                })
              )}
            </main>
          )}

          {lobbyTab === 'badges' && profile && (
            <main className="panel" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 14, fontWeight: 900 }}>🏅 {t.badgesTitle} ({profile.unlockedAchievements.length}/{ACHIEVEMENTS.length})</div>
              {ACHIEVEMENTS.map((ach) => {
                const done = profile.unlockedAchievements.includes(ach.id);
                return (
                  <div key={ach.id} style={{ padding: 10, borderRadius: 12, border: `1.5px solid ${done ? '#10b981' : 'var(--border)'}`, opacity: done ? 1 : 0.6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, fontWeight: 900 }}>
                      <span>{done ? '✅' : '🔒'} {ach.title}</span>
                      <span style={{ color: '#fbbf24', fontSize: 11 }}>{ach.rewardText}</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{ach.desc}</div>
                  </div>
                );
              })}
            </main>
          )}

          <nav className="bottom-nav">
            <button className={`nav-tab ${lobbyTab === 'play' ? 'active' : ''}`} onClick={() => setLobbyTab('play')}>
              <span style={{ fontSize: 15 }}>🎮</span><span>{t.tabPlay}</span>
            </button>
            <button className={`nav-tab ${lobbyTab === 'chests' ? 'active' : ''}`} onClick={() => setLobbyTab('chests')}>
              {(profile?.chestsAvailable ?? 0) > 0 && <span className="nav-dot" />}
              <span style={{ fontSize: 15 }}>🎁</span><span>{t.tabChest}</span>
            </button>
            <button className={`nav-tab ${lobbyTab === 'shop' ? 'active' : ''}`} onClick={() => setLobbyTab('shop')}>
              <span style={{ fontSize: 15 }}>🛒</span><span>{t.tabShop}</span>
            </button>
            <button className={`nav-tab ${lobbyTab === 'rank' ? 'active' : ''}`} onClick={() => setLobbyTab('rank')}>
              <span style={{ fontSize: 15 }}>🏆</span><span>{t.tabRank}</span>
            </button>
            <button className={`nav-tab ${lobbyTab === 'badges' ? 'active' : ''}`} onClick={() => setLobbyTab('badges')}>
              <span style={{ fontSize: 15 }}>🏅</span><span>{t.tabBadges}</span>
            </button>
          </nav>
        </>
      )}

      {screen === 'waiting' && (
        <main style={{ display: 'flex', flexDirection: 'column', gap: 16, flex: 1, justifyContent: 'center', textAlign: 'center' }}>
          <div className="panel">
            <div style={{ fontSize: 13, color: 'var(--highlight)', fontWeight: 900 }}>{rankTier.icon} {rankTier.name}</div>
            <div style={{ fontSize: 48, fontWeight: 900, margin: '10px 0' }}>{queueCount}/4</div>
            <div style={{ fontSize: 13, color: 'var(--text-muted)', fontWeight: 700 }}>
              {waitSeconds > 8 ? t.searchingOwn : t.searchingAll}
            </div>
            <div style={{ fontSize: 15, fontWeight: 800, marginTop: 6 }}>{t.botsIn}: <span style={{ color: 'var(--highlight)' }}>{waitSeconds} {t.secUnit}</span></div>
          </div>
          <button className="btn-secondary" onClick={async () => { if (uid) await leaveMatchmakingQueue(uid); setScreen('home'); }}>{t.cancel}</button>
        </main>
      )}

      {screen === 'game' && game && (
        <>
          <section className="players-grid">
            {game.players.map((p, idx) => {
              const active = game.status === 'playing' && idx === game.turnIndex;
              const pTier = getRankTier(p.rp ?? 0);
              return (
                <div key={p.uid} className={`player-chip ${active ? 'active' : ''}`}>
                  <div className="player-name">{pTier.icon} {p.nickname}</div>
                  <div className={`player-sub ${active && turnSecondsLeft <= 5 ? 'timer-urgent' : ''}`}>
                    {active ? `🔥 ${turnSecondsLeft}${t.secUnit}` : `${p.hand.length} ${t.cardsUnit}`}
                  </div>
                </div>
              );
            })}
          </section>

          <section className="board-grid">
            {Array.from({ length: MAX_BLOCKS }, (_, slotIdx) => {
              const block = game.blocks[slotIdx];
              const isSelectable = Boolean(block && game.pendingCard && isMyTurn) && canPlaceOnBlock(block, game.pendingCard!);
              return (
                <div
                  key={slotIdx}
                  className={`block-slot ${block ? 'filled' : ''} ${isSelectable ? 'selectable' : ''}`}
                  onClick={() => {
                    if (isSelectable && gameId && uid) {
                      soundFx.playPlace();
                      executeGameMove(gameId, uid, { type: 'PLACE', target: { kind: 'existing', blockIndex: slotIdx } });
                    }
                  }}
                >
                  {block ? (
                    <>
                      <div className="card-stack">
                        {block.cards.map((c) => (
                          <div key={c.id} className={`mini-card ${getCardColorClass(c)}`}>
                            {formatCard(c)}
                          </div>
                        ))}
                      </div>
                      <span className="block-badge">={calculateBlockValue(block)}</span>
                    </>
                  ) : (
                    <span className="block-badge" style={{ margin: 'auto', opacity: 0.55 }}>#{slotIdx + 1}</span>
                  )}
                </div>
              );
            })}
          </section>

          {game.pendingCard && isMyTurn && (
            <div className="panel pending-stage">
              <div style={{ fontSize: 13, fontWeight: 900 }}>✨ {t.drawnCard} ✨</div>
              <div key={game.pendingCard.id} className={`hero-card ${getCardColorClass(game.pendingCard)}`}>
                {formatCard(game.pendingCard)}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 700 }}>{t.placeHint}</div>
              {canOpenNewBlock && (
                <button
                  className="btn-primary"
                  onClick={() => {
                    if (gameId && uid) {
                      soundFx.playPlace();
                      executeGameMove(gameId, uid, { type: 'PLACE', target: { kind: 'new' } });
                    }
                  }}
                >
                  ➕ {t.newBlock}
                </button>
              )}
            </div>
          )}

          {me && (
            <section className="my-hand-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--text-muted)' }}>
                  🃏 {t.deck}: {game.deck.length} {tableTotal > 0 ? `• ${t.table}: +${tableTotal}` : ''}
                </span>
                <span style={{ fontSize: 19, fontWeight: 900 }}>
                  {t.myTotal}: <span style={{ color: me.total >= 40 ? '#fbbf24' : '#10b981' }}>{me.total}</span> / 50
                </span>
              </div>
              <div className="progress-track">
                <div
                  className={`progress-fill ${me.total >= 40 ? 'danger-zone' : ''}`}
                  style={{ width: `${Math.min(100, (me.total / 50) * 100)}%` }}
                />
              </div>
              <div className="hand-cards-scroll">
                {me.hand.length === 0 ? (
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t.noCardsYet}</span>
                ) : (
                  me.hand.map((c) => (
                    <span key={c.id} className={`hand-pill ${getCardColorClass(c)}`}>
                      {formatCard(c)}
                    </span>
                  ))
                )}
              </div>
            </section>
          )}

          {game.status === 'playing' ? (
            <section className="action-row">
              <button
                className="btn-primary"
                disabled={!isMyTurn || Boolean(game.pendingCard)}
                onClick={() => {
                  if (gameId && uid) {
                    soundFx.playFlip();
                    executeGameMove(gameId, uid, { type: 'DRAW' });
                  }
                }}
              >
                🃏 {t.drawCard}
              </button>
              <button
                className="btn-accent"
                disabled={!isMyTurn || Boolean(game.pendingCard) || game.blocks.length === 0}
                onClick={() => {
                  if (gameId && uid) executeGameMove(gameId, uid, { type: 'TAKE' });
                }}
              >
                💰 {t.takeTable}
              </button>
            </section>
          ) : (
            <section className="panel" style={{ textAlign: 'center', borderColor: 'var(--highlight)' }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--highlight)' }}>🎉 {t.matchDone} 🎉</div>
              <div style={{ fontSize: 20, fontWeight: 900, margin: '6px 0' }}>
                🏆 {t.winner}: {game.players.find((p) => p.uid === game.winnerUid)?.nickname ?? '-'}
              </div>
              {matchResultSummary && (
                <div style={{ fontSize: 13, fontWeight: 900, marginBottom: 10, color: matchResultSummary.rpDelta >= 0 ? '#10b981' : '#ef4444' }}>
                  {matchResultSummary.rpDelta >= 0 ? `+${matchResultSummary.rpDelta}` : matchResultSummary.rpDelta} RP • +{matchResultSummary.xpDelta} XP
                </div>
              )}
              <button
                className="btn-primary"
                onClick={() => {
                  soundFx.playFlip();
                  setGame(null);
                  setGameId(null);
                  setScreen('home');
                }}
              >
                🏠 {t.backLobby}
              </button>
            </section>
          )}
        </>
      )}
    </div>
  );
}
