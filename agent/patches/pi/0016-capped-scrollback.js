// local patch 0016 — capped scrollback + rewind memory release (helper block injected into the bundle chunk).
// Plain-JS port of packages/coding-agent/src/modes/interactive/scrollback-capper.ts and
// components/evicted-turn-placeholder.ts (branch feat/tui-capped-scrollback, commit b15d80d67),
// plus the interactive-mode glue the clone wires in setupScrollbackCapper. Everything is wrapped
// in one function so the comma-term boot in the init chain can call it with the mode instance.

function __piScrollbackCapperBoot(mode) {
	try {
	if (mode.__piCapperBooted) return;
	mode.__piCapperBooted = true;
	const capperRef = { current: undefined };
	let passSignature = "";
	let wrappedRunner = undefined;
	let renderWrapped = false;

	const boot = () => {
		try {
			// Width tracking: the capper measures child spans at the width the chat last rendered at.
			const cc = mode.chatContainer;
			if (cc && !renderWrapped && typeof cc.render === "function") {
				renderWrapped = true;
				const origRender = cc.render.bind(cc);
				cc.render = (w) => {
					cc.lastRenderWidth = w;
					return origRender(w);
				};
			}
			// Emit wrap: observe extension-driven session_tree rewinds without a runner seam.
			const runner = mode.session && mode.session.extensionRunner;
			if (runner && runner !== wrappedRunner && typeof runner.emit === "function") {
				wrappedRunner = runner;
				const origEmit = runner.emit.bind(runner);
				runner.emit = function (event) {
					const result = origEmit(event);
					try {
						if (event && event.type === "session_tree" && event.fromExtension === true) {
							capperRef.current && capperRef.current.onSessionTreeRewind();
						}
					} catch {}
					return result;
				};
			}
			// Capper construction: needs the fullscreen transcript scroll view and the chat.
			if (!capperRef.current && cc && mode.transcriptScrollView) {
				const scrollView = mode.transcriptScrollView;
				const capTurns = () => {
					try {
						const v = mode.settingsManager && typeof mode.settingsManager.getScrollbackTurns === "function"
							? mode.settingsManager.getScrollbackTurns()
							: undefined;
						if (typeof v === "number" && v >= 0) return v;
					} catch {}
					const env = Number(process.env.PI_SCROLLBACK_TURNS);
					return Number.isFinite(env) && env >= 0 ? env : 50;
				};
				capperRef.current = new __piScrollbackCapper({
					chatContainer: cc,
					getViewport: () => {
						if (!(mode.renderer instanceof TuiAltScreen)) return undefined;
						const contentWidth = cc.lastRenderWidth;
						if (contentWidth < 1) return undefined;
						let topOffset = 0;
						for (const sibling of mode.documentContainer.children) {
							if (sibling === cc) break;
							topOffset += sibling.render(contentWidth).length;
						}
						return {
							scrollTop: scrollView.scrollTop,
							viewportHeight: scrollView.viewportHeight,
							contentWidth,
							topOffset,
						};
					},
					isFollowingEnd: () => scrollView.isFollowingEnd,
					getEntries: () => mode.sessionManager.getEntries(),
					buildContextEntryIds: () => {
						const ids = new Set();
						for (const entry of mode.sessionManager.buildContextEntries()) ids.add(entry.id);
						return ids;
					},
					renderEntrySlice: (entries) => __piRenderEntrySlice(mode, entries),
					isLiveComponent: (component) => {
						if (component === mode.streamingComponent) return true;
						for (const tool of mode.pendingTools.values()) if (tool === component) return true;
						return false;
					},
					capTurns,
					requestRender: () => mode.ui.requestRender(),
				});
			}
			// One pass per timer tick, cheap-skipped when nothing scroll-visible changed.
			const capper = capperRef.current;
			if (!capper || !mode.transcriptScrollView) return;
			const children = mode.chatContainer.children;
			const signature = [
				mode.transcriptScrollView.scrollTop,
				children.length,
				children.length > 0 ? 1 : 0,
				mode.renderer instanceof TuiAltScreen ? 1 : 0,
			].join(":");
			if (signature === passSignature) {
				capper.reconcileIfPending();
				return;
			}
			passSignature = signature;
			capper.reconcile();
		} catch {}
	};
	const timer = setInterval(boot, 200);
	timer.unref && timer.unref();
	} catch {}
}

function __piRenderEntrySlice(mode, entries) {
	const realContainer = mode.chatContainer;
	const realPendingTools = new Map(mode.pendingTools);
	const realCacheWarmingNotice = mode.cacheWarmingNotice;
	const realLastStatusSpacer = mode.lastStatusSpacer;
	const realLastStatusText = mode.lastStatusText;
	const scratch = new Container();
	mode.chatContainer = scratch;
	try {
		mode.renderSessionEntries(entries);
		return scratch.children.slice();
	} finally {
		mode.chatContainer = realContainer;
		mode.pendingTools.clear();
		for (const pair of realPendingTools) mode.pendingTools.set(pair[0], pair[1]);
		mode.cacheWarmingNotice = realCacheWarmingNotice;
		mode.lastStatusSpacer = realLastStatusSpacer;
		mode.lastStatusText = realLastStatusText;
	}
}

// ---- EvictedTurnPlaceholder (plain-JS port; ANSI dim instead of theme import) ----------------
const __PI_OSC133_ZONE_START = "\x1b]133;A\x07";
const __PI_OSC133_ZONE_END = "\x1b]133;B\x07";
const __PI_OSC133_ZONE_FINAL = "\x1b]133;C\x07";

class EvictedTurnPlaceholder {
	constructor(firstEntryId, lastEntryId, heightLines, abandoned = false) {
		this.firstEntryId = firstEntryId;
		this.lastEntryId = lastEntryId;
		this.heightLines = Math.max(1, Math.floor(heightLines));
		this.abandoned = abandoned;
		this.cachedWidth = -1;
		this.cachedLines = undefined;
	}
	invalidate() {
		this.cachedWidth = -1;
		this.cachedLines = undefined;
	}
	render(width) {
		if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
		const lines = new Array(this.heightLines);
		const label = "\x1b[2m  \u22ee earlier turn (loads on scroll)\x1b[22m";
		for (let i = 0; i < this.heightLines; i++) lines[i] = "";
		lines[0] = __PI_OSC133_ZONE_START + label;
		if (this.heightLines > 1) {
			lines[this.heightLines - 1] = __PI_OSC133_ZONE_END + __PI_OSC133_ZONE_FINAL + lines[this.heightLines - 1];
		} else {
			lines[0] = __PI_OSC133_ZONE_START + __PI_OSC133_ZONE_END + __PI_OSC133_ZONE_FINAL + label;
		}
		this.cachedWidth = width;
		this.cachedLines = lines;
		return lines;
	}
}

// ---- ScrollbackCapper (plain-JS port of scrollback-capper.ts) --------------------------------
function __piEntryIdOf(component) {
	const carrier = component;
	if (typeof carrier.messageId === "string" && carrier.messageId.length > 0) return carrier.messageId;
	if (carrier.entry && typeof carrier.entry.id === "string") return carrier.entry.id;
	return undefined;
}

class __piScrollbackCapper {
	constructor(deps) {
		this.deps = deps;
		this.pendingRewind = false;
		this.entryIndexCache = undefined;
	}
	onSessionTreeRewind() {
		this.pendingRewind = true;
		this.reconcile();
	}
	reset() {
		this.pendingRewind = false;
	}
	reconcileIfPending() {
		if (this.pendingRewind) this.reconcile();
	}
	entryIndex() {
		const entries = this.deps.getEntries();
		if (this.entryIndexCache && this.entryIndexCache.length === entries.length) return this.entryIndexCache.map;
		const map = new Map();
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i];
			if (entry) map.set(entry.id, i);
		}
		this.entryIndexCache = { length: entries.length, map };
		return map;
	}
	measureSpans(contentWidth, topOffset) {
		const spans = [];
		let top = topOffset;
		for (const child of this.deps.chatContainer.children) {
			const height = child.render(contentWidth).length;
			spans.push({ component: child, top, height });
			top += height;
		}
		return spans;
	}
	buildGroups(spans) {
		const children = this.deps.chatContainer.children;
		const groups = [];
		let current = undefined;
		const flush = () => {
			if (current && current.components.length > 0) groups.push(current);
			current = undefined;
		};
		for (let i = 0; i < children.length; i++) {
			const child = children[i];
			const span = spans[i];
			if (child instanceof EvictedTurnPlaceholder) {
				flush();
				groups.push({
					startIndex: i,
					components: [child],
					anchorEntryId: child.firstEntryId,
					spanEntryIds: [child.firstEntryId, child.lastEntryId],
					isPlaceholder: true,
					pinned: false,
					top: span.top,
					height: span.height,
				});
				continue;
			}
			const isUser = child instanceof UserMessageComponent;
			const spacerBeforeUser = !isUser && child instanceof Spacer && children[i + 1] instanceof UserMessageComponent;
			if (isUser || spacerBeforeUser) {
				flush();
				current = {
					startIndex: i,
					components: [],
					anchorEntryId: undefined,
					spanEntryIds: [],
					isPlaceholder: false,
					pinned: false,
					top: span.top,
					height: 0,
				};
			}
			if (!current) {
				current = {
					startIndex: i,
					components: [],
					anchorEntryId: undefined,
					spanEntryIds: [],
					isPlaceholder: false,
					pinned: true,
					top: span.top,
					height: 0,
				};
			}
			current.components.push(child);
			const id = __piEntryIdOf(child);
			if (id) {
				current.spanEntryIds.push(id);
				if (isUser && current.anchorEntryId === undefined) current.anchorEntryId = id;
			}
			current.height = span.top + span.height - current.top;
		}
		flush();
		for (let i = 1; i < groups.length; i++) {
			const group = groups[i];
			if (!group.pinned && group.anchorEntryId === undefined && !group.isPlaceholder) {
				const previous = groups[i - 1];
				if (!previous.isPlaceholder && !previous.pinned) {
					previous.components.push(...group.components);
					previous.spanEntryIds.push(...group.spanEntryIds);
					previous.height = group.top + group.height - previous.top;
					groups.splice(i, 1);
					i--;
				}
			}
		}
		return groups;
	}
	fileOrderSpan(ids, index) {
		let min = Number.POSITIVE_INFINITY;
		let max = -1;
		let first = "";
		let last = "";
		for (const id of ids) {
			const position = index.get(id);
			if (position === undefined) continue;
			if (position < min) {
				min = position;
				first = id;
			}
			if (position > max) {
				max = position;
				last = id;
			}
		}
		return max >= 0 ? { first, last } : undefined;
	}
	measuredHeight(group, spans) {
		const first = spans[group.startIndex];
		const last = spans[group.startIndex + group.components.length - 1];
		if (!first || !last) return 0;
		return last.top + last.height - first.top;
	}
	evictGroup(group, spans, index, abandoned = false) {
		const spanIds = this.fileOrderSpan(group.spanEntryIds, index);
		if (!spanIds) return false;
		const height = this.measuredHeight(group, spans);
		if (height < 1) return false;
		const placeholder = new EvictedTurnPlaceholder(spanIds.first, spanIds.last, height, abandoned);
		this.deps.chatContainer.children.splice(group.startIndex, group.components.length, placeholder);
		return true;
	}
	executeRewindEviction(spans) {
		const contextIds = this.deps.buildContextEntryIds();
		const groups = this.buildGroups(spans);
		const index = this.entryIndex();
		let mutated = false;
		for (let gi = groups.length - 1; gi >= 0; gi--) {
			const group = groups[gi];
			if (group.isPlaceholder || group.pinned) continue;
			if (group.anchorEntryId === undefined) continue;
			if (contextIds.has(group.anchorEntryId)) continue;
			if (!index.has(group.anchorEntryId)) continue;
			if (group.components.some((component) => this.deps.isLiveComponent(component))) continue;
			if (this.evictGroup(group, spans, index, true)) mutated = true;
		}
		if (mutated) this.deps.requestRender();
	}
	reconcile() {
		const viewport = this.deps.getViewport();
		if (!viewport || viewport.contentWidth < 1) return;
		const children = this.deps.chatContainer.children;
		if (children.length === 0) return;
		const spans = this.measureSpans(viewport.contentWidth, viewport.topOffset);
		const viewportHeight = Math.max(1, viewport.viewportHeight);
		const nearStart = viewport.scrollTop - viewportHeight;
		const nearEnd = viewport.scrollTop + 2 * viewportHeight;
		if (this.pendingRewind && this.deps.isFollowingEnd()) {
			this.pendingRewind = false;
			this.executeRewindEviction(spans);
			return;
		}
		const groups = this.buildGroups(spans);
		const intersectsNear = (top, height) => top < nearEnd && top + height > nearStart;
		let mutated = false;
		const index = this.entryIndex();
		const entries = this.deps.getEntries();
		for (let gi = groups.length - 1; gi >= 0; gi--) {
			const group = groups[gi];
			if (!group.isPlaceholder) continue;
			if (!intersectsNear(group.top, group.height)) continue;
			const placeholder = group.components[0];
			if (placeholder.abandoned && this.deps.isFollowingEnd()) continue;
			const firstIndex = index.get(placeholder.firstEntryId);
			const lastIndex = index.get(placeholder.lastEntryId);
			if (firstIndex === undefined || lastIndex === undefined || lastIndex < firstIndex) continue;
			const slice = entries.slice(firstIndex, lastIndex + 1);
			let components;
			try {
				components = this.deps.renderEntrySlice(slice);
			} catch {
				continue;
			}
			if (components.length === 0) continue;
			children.splice(group.startIndex, 1, ...components);
			mutated = true;
		}
		if (mutated) {
			this.deps.requestRender();
			return;
		}
		const cap = this.deps.capTurns();
		if (cap <= 0) return;
		let turnCount = 0;
		const evictable = [];
		for (let gi = groups.length - 1; gi >= 0; gi--) {
			const group = groups[gi];
			const isTurn = group.isPlaceholder || group.anchorEntryId !== undefined;
			if (isTurn) turnCount++;
			if (group.isPlaceholder || group.pinned) continue;
			if (group.anchorEntryId === undefined) continue;
			if (turnCount <= cap) continue;
			if (intersectsNear(group.top, group.height)) continue;
			if (group.components.some((component) => this.deps.isLiveComponent(component))) continue;
			evictable.push(group);
		}
		let evicted = false;
		for (const group of evictable) {
			if (this.evictGroup(group, spans, index)) evicted = true;
		}
		if (evicted) this.deps.requestRender();
	}
}
