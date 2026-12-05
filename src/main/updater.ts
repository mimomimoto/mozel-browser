// Updates through Electron's built-in autoUpdater (Squirrel.Mac), reading a static feed (`serverType: 'json'`):
// one JSON file on a public bucket that names the current release. Squirrel compares that name with this build's
// CFBundleShortVersionString and fetches the named zip only when it is newer (docs/RELEASE.md, "The feed"). In
// Squirrel's default mode a server must answer 204 when there is nothing new, and a static file never does: the app
// would fetch and install the same build every six hours.
//
// The feed is the stable one baked into the build, a developer's MOZEL_UPDATE_FEED, or for a while the alpha feed a
// profile kept from an earlier build (`planFeed` in shared/updates.ts). Nothing is contacted in a run from source.
// Before Squirrel's own check the feed is read once more by Mozel, so the status can name the version on its way;
// a profile on its kept alpha feed reads the stable feed first, and moves to it once it names a release at least as
// new as this build.

import { appendFileSync } from 'node:fs';
import { app, autoUpdater } from 'electron';

import type { UpdateStatus } from '../shared/ipc.ts';
import { currentReleaseOf, planFeed, semverCompare, squirrelVersionForStable, squirrelWouldUpdate, type FeedPlan, type UpdateSettings } from '../shared/updates.ts';

export interface UpdaterDeps {
  notify: (message: string) => void;
  onStatus: (status: UpdateStatus) => void;
  /** This build's version, what Squirrel compares the feed's current release with (app.getVersion()). */
  version: string;
  /** The stable feed, from the build (shared/updates.ts `stableFeedFromPackage`). */
  stableFeed: string;
  /** MOZEL_UPDATE_FEED: a developer's feed for this run (https only), followed instead of the others. */
  overrideFeed?: string | null;
  /** The kept alpha feed is done with: main removes it from the settings file. */
  forgetAlphaFeed?: () => void;
  /** Reads the feed's JSON before Squirrel does (https only; a failure is not an error, Squirrel's check still runs). */
  fetchFeed?: (url: string) => Promise<unknown>;
  /**
   * A stand-in for the tests (`MOZEL_UPDATER`, a file; `MOZEL_UPDATER_FEED`, a version). Nothing is fetched. Without a
   * version, an update is ready at once. With one, it is the feed's current release: Check now walks through checking,
   * downloading and ready (or up to date when it is this build's version), on short timers. Installing writes a line to
   * the file and quits, as Squirrel's restart would end this run.
   */
  standIn?: { file: string; latest?: string };
}

const SIX_HOURS = 6 * 60 * 60_000;
const STAND_IN_STEP_MS = 40;

export class Updater {
  private status: UpdateStatus = { phase: 'off' };
  private timer: NodeJS.Timeout | null = null;
  private wired = false;
  private feedUrl: string | null = null;
  private plan: FeedPlan | null = null;
  private settings: UpdateSettings = { auto: true, alphaUntilStable: null };
  /** The version Squirrel was told this build has (`squirrelVersionForStable` on the stable feed). */
  private told: string;
  /** What the feed named when it was last read by Mozel; what `downloading` shows. */
  private latest: string | null = null;
  private checkSeq = 0;
  private readonly deps: UpdaterDeps;

  constructor(deps: UpdaterDeps) {
    this.deps = deps;
    this.told = deps.version;
  }

  current(): UpdateStatus {
    return this.status;
  }

  /** Applies the settings: a feed (`planFeed`); with `auto` a check now and every six hours, else idle until Check now. */
  configure(settings: UpdateSettings): void {
    this.settings = settings;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.checkSeq++;
    const standIn = this.deps.standIn;
    if (standIn && standIn.latest === undefined) {
      this.feedUrl = 'https://stand-in.invalid/feed.json';
      this.set({ phase: 'ready', version: 'stand-in' });
      return;
    }
    if (!standIn && !app.isPackaged) {
      this.feedUrl = null;
      this.set({ phase: 'unavailable', reason: 'Updates work in the packaged, signed app only' });
      return;
    }
    const plan = this.planNow(null);
    if (plan.kind === 'refused') {
      this.feedUrl = null;
      this.plan = null;
      this.set({ phase: 'error', message: plan.message });
      return;
    }
    if (!this.point(plan)) return;
    if (!settings.auto) {
      this.set({ phase: 'off' });
      return;
    }
    this.set({ phase: 'idle', checkedAt: null, latest: null });
    void this.check();
    this.timer = setInterval(() => void this.check(), SIX_HOURS);
    this.timer.unref();
  }

  /** Check now, or the six-hourly check. Does nothing while one is under way or without a feed. */
  async check(): Promise<void> {
    if (!this.feedUrl || this.status.phase === 'unavailable' || this.status.phase === 'checking' || this.status.phase === 'downloading' || this.status.phase === 'ready') return;
    const seq = ++this.checkSeq;
    this.set({ phase: 'checking' });
    if (this.deps.standIn) {
      await this.standInCheck(seq, this.deps.standIn);
      return;
    }
    this.latest = null;
    // On a kept alpha feed, the stable feed first: once it names a release at least as new as this build, follow it.
    if (this.plan?.kind === 'feed' && this.plan.source === 'alpha' && this.deps.fetchFeed) {
      let stableLatest: string | null;
      try {
        stableLatest = currentReleaseOf(await this.deps.fetchFeed(this.deps.stableFeed));
      } catch {
        stableLatest = null;
      }
      if (seq !== this.checkSeq) return;
      const next = this.planNow(stableLatest);
      if (next.kind === 'feed' && next.source === 'stable' && !this.point(next)) return;
    }
    if (!this.feedUrl) return;
    if (this.deps.fetchFeed) {
      try {
        this.latest = currentReleaseOf(await this.deps.fetchFeed(this.feedUrl));
      } catch {
        this.latest = null;
      }
    }
    if (seq !== this.checkSeq) return;
    // What Mozel read says there is nothing Squirrel would fetch: say so without a second request.
    if (this.latest !== null && !squirrelWouldUpdate(this.told, this.latest)) {
      this.set({ phase: 'idle', checkedAt: Date.now(), latest: this.unreachable(this.latest) });
      return;
    }
    try {
      autoUpdater.checkForUpdates();
    } catch (err) {
      this.set({ phase: 'error', message: String(err) });
    }
  }

  /** Installs the downloaded update and restarts (main asks and puts everything away first: app.ts, `update:install`). */
  install(): void {
    if (this.status.phase !== 'ready') return;
    if (this.deps.standIn) {
      appendFileSync(this.deps.standIn.file, 'installed\n');
      app.quit();
      return;
    }
    autoUpdater.quitAndInstall();
  }

  private async standInCheck(seq: number, standIn: { file: string; latest?: string }): Promise<void> {
    const latest = standIn.latest ?? 'stand-in';
    const pause = () => new Promise<void>((resolve) => setTimeout(resolve, STAND_IN_STEP_MS));
    await pause();
    if (seq !== this.checkSeq) return;
    if (!squirrelWouldUpdate(this.told, latest)) {
      this.set({ phase: 'idle', checkedAt: Date.now(), latest: this.unreachable(latest) });
      return;
    }
    this.set({ phase: 'downloading', version: latest });
    await pause();
    if (seq !== this.checkSeq) return;
    this.set({ phase: 'ready', version: latest });
    this.deps.notify(`Mozel ${latest} is ready · Settings › About › Updates to restart`);
  }

  private wire(): void {
    if (this.wired) return;
    this.wired = true;
    autoUpdater.on('checking-for-update', () => this.set({ phase: 'checking' }));
    autoUpdater.on('update-available', () => this.set({ phase: 'downloading', version: this.latest }));
    autoUpdater.on('update-not-available', () => this.set({ phase: 'idle', checkedAt: Date.now(), latest: this.latest === null ? null : this.unreachable(this.latest) }));
    autoUpdater.on('update-downloaded', (_event, _notes, name) => {
      const version = name || this.latest || 'a new version';
      this.set({ phase: 'ready', version });
      this.deps.notify(`Mozel ${version} is ready · Settings › About › Updates to restart`);
    });
    autoUpdater.on('error', (err) => this.set({ phase: 'error', message: err.message }));
  }

  /** The plan for now, from the settings, the override and what the stable feed was last seen to name. */
  private planNow(stableLatest: string | null): FeedPlan {
    return planFeed({ override: this.deps.overrideFeed ?? null, stableFeed: this.deps.stableFeed, alphaUntilStable: this.settings.alphaUntilStable, running: this.deps.version, stableLatest });
  }

  /**
   * Points Squirrel at the plan's feed. On the stable feed a pre-release tells Squirrel a version just below its
   * release, so that Squirrel takes the stable of its own number as newer, as SemVer does: Squirrel's updater is made
   * anew by each setFeedURL and keeps the version it was given then, so the build's own version is put back at once.
   * Forgets a kept alpha feed when the plan says so. False when Squirrel refused the feed (the status says why).
   */
  private point(plan: FeedPlan & { kind: 'feed' }): boolean {
    const told = plan.source === 'stable' ? squirrelVersionForStable(this.deps.version) : this.deps.version;
    if (!this.deps.standIn) {
      const own = app as unknown as { setVersion?: (version: string) => void };
      const canTell = told === this.deps.version || typeof own.setVersion === 'function';
      try {
        if (told !== this.deps.version && canTell) own.setVersion!.call(app, told);
        autoUpdater.setFeedURL({ url: plan.url, serverType: 'json' });
      } catch (err) {
        this.feedUrl = null;
        this.plan = null;
        this.set({ phase: 'error', message: `Feed URL rejected: ${String(err)}` });
        return false;
      } finally {
        if (told !== this.deps.version && canTell) own.setVersion!.call(app, this.deps.version);
      }
      this.told = canTell ? told : this.deps.version;
      this.wire();
    } else this.told = told;
    this.feedUrl = plan.url;
    this.plan = plan;
    if (plan.dropAlpha) {
      this.settings = { ...this.settings, alphaUntilStable: null };
      this.deps.forgetAlphaFeed?.();
    }
    return true;
  }

  /** The feed's release when it is newer than this build by SemVer and Squirrel still would not take it; else null. */
  private unreachable(latest: string): string | null {
    if (latest === this.deps.version) return null;
    const order = semverCompare(latest, this.deps.version);
    return order === 1 ? latest : null;
  }

  private set(status: UpdateStatus): void {
    this.status = status;
    this.deps.onStatus(status);
  }
}
