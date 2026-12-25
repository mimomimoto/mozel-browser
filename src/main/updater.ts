// Updates through Electron's autoUpdater (Squirrel.Mac) with a static feed (`serverType: 'json'`): one JSON file
// naming the current release. Squirrel compares that name with CFBundleShortVersionString and downloads the zip only
// when it is newer (docs/RELEASE.md, "The feed"). Squirrel's default mode expects a 204 when nothing is new, which a
// static file never returns, so the app would reinstall the same build every six hours.
//
// The feed is the stable one baked into the build, or MOZEL_UPDATE_FEED (`planFeed` in shared/updates.ts). A run
// from source contacts nothing. Mozel reads the feed once itself before Squirrel's check so the status can name the
// incoming version.

import { app, autoUpdater } from 'electron';

import type { UpdateStatus } from '../shared/ipc.ts';
import { currentReleaseOf, planFeed, semverCompare, squirrelVersionForStable, squirrelWouldUpdate, type UpdateSettings } from '../shared/updates.ts';

interface UpdaterDeps {
  notify: (message: string) => void;
  onStatus: (status: UpdateStatus) => void;
  /** This build's version (app.getVersion()), which Squirrel compares with the feed's release. */
  version: string;
  /** The stable feed from the build (`stableFeedFromPackage`). */
  stableFeed: string;
  /** MOZEL_UPDATE_FEED: a developer's https feed for this run, used instead of the stable one. */
  overrideFeed?: string | null;
  /** Reads the feed's JSON before Squirrel does (https only). A failure is not an error: Squirrel's check still runs. */
  fetchFeed?: (url: string) => Promise<unknown>;
}

const SIX_HOURS = 6 * 60 * 60_000;

export class Updater {
  private status: UpdateStatus = { phase: 'off' };
  private timer: NodeJS.Timeout | null = null;
  private wired = false;
  private feedUrl: string | null = null;
  /** The version Squirrel was given for this build (`squirrelVersionForStable` on the stable feed). */
  private told: string;
  /** The release the feed named when Mozel last read it, shown while downloading. */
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

  /** Applies the settings: sets the feed, and with `auto` checks now and every six hours, else waits for Check now. */
  configure(settings: UpdateSettings): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.checkSeq++;
    if (!app.isPackaged) {
      this.feedUrl = null;
      this.set({ phase: 'unavailable', reason: 'Updates work in the packaged, signed app only' });
      return;
    }
    const plan = planFeed({ override: this.deps.overrideFeed ?? null, stableFeed: this.deps.stableFeed });
    if (plan.kind === 'refused') {
      this.feedUrl = null;
      this.set({ phase: 'error', message: plan.message });
      return;
    }
    // A version on its way, or here and waiting for the restart, stays so whatever the switch says.
    const coming = this.status.phase === 'downloading' || this.status.phase === 'ready';
    if (!coming) {
      if (!this.point(plan)) return;
      this.set(settings.auto ? { phase: 'idle', checkedAt: null, latest: null } : { phase: 'off' });
    }
    if (!settings.auto) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), SIX_HOURS);
    this.timer.unref();
  }

  /** Check now, or the six-hourly check. No-op while a check is running or without a feed. */
  async check(): Promise<void> {
    if (!this.feedUrl || this.status.phase === 'unavailable' || this.status.phase === 'checking' || this.status.phase === 'downloading' || this.status.phase === 'ready') return;
    const seq = ++this.checkSeq;
    this.set({ phase: 'checking' });
    this.latest = null;
    if (this.deps.fetchFeed) {
      try {
        this.latest = currentReleaseOf(await this.deps.fetchFeed(this.feedUrl));
      } catch {
        this.latest = null;
      }
    }
    if (seq !== this.checkSeq) return;
    // The feed names nothing Squirrel would download: report that without a second request.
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

  /** Installs the downloaded update and restarts. Main confirms and closes everything first (`update:install`). */
  install(): void {
    if (this.status.phase !== 'ready') return;
    autoUpdater.quitAndInstall();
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

  /**
   * Points Squirrel at the plan's feed. On the stable feed a pre-release reports a version just below its release, so
   * Squirrel treats the stable release of the same number as newer, as SemVer does. Each setFeedURL recreates Squirrel's
   * updater with the version given then, so the build's own version is restored right after.
   * False when Squirrel refused the feed (the status says why).
   */
  private point(plan: { url: string; source: 'override' | 'stable' }): boolean {
    const told = plan.source === 'stable' ? squirrelVersionForStable(this.deps.version) : this.deps.version;
    const own = app as unknown as { setVersion?: (version: string) => void };
    const canTell = told === this.deps.version || typeof own.setVersion === 'function';
    try {
      if (told !== this.deps.version && canTell) own.setVersion!.call(app, told);
      autoUpdater.setFeedURL({ url: plan.url, serverType: 'json' });
    } catch (err) {
      this.feedUrl = null;
      this.set({ phase: 'error', message: `Feed URL rejected: ${String(err)}` });
      return false;
    } finally {
      if (told !== this.deps.version && canTell) own.setVersion!.call(app, this.deps.version);
    }
    this.told = canTell ? told : this.deps.version;
    this.wire();
    this.feedUrl = plan.url;
    return true;
  }

  /** The feed's release when it is newer by SemVer but Squirrel would not take it, else null. */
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
