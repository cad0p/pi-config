# local patch 0015 — lazy model snapshot. perl -0pi substitution program (slurp mode).
# Ordering matters exactly like 0010: the call-site substitutions (1,2) must run before the
# method insertions (3,4), because the inserted readable modelSnapshot() itself contains a
# this.updateModelSnapshot(); line that substitution 1 would otherwise rewrite. The inserted
# minified reader uses "t" instead of "this" for the same reason.

# --- 1. readable call sites: the nine "this.updateModelSnapshot();" statements ------------
s{^([ ]+)this\.updateModelSnapshot\(\);$}{$1this.invalidateModelSnapshot();}gm;

# --- 2. minified call sites (comma-chained or inline) --------------------------------------
s#this\.updateModelSnapshot\(\)#this.invalidateModelSnapshot()#g;

# --- 3. readable: insert invalidateModelSnapshot/modelSnapshot and clear the flag in the walk
s#    updateModelSnapshot\(\) \{\n        const all = \[\.\.\.this\.models\.getModels\(\)\];#    /* local patch 0015: registrations invalidate the snapshot; the catalog walk runs once on the first read after a burst instead of once per registration. */
    invalidateModelSnapshot() {
        this.modelSnapshotDirty = true;
    }
    /* local patch 0015: read path — rebuilds an invalidated snapshot once, then serves reads until the next invalidation. */
    modelSnapshot() {
        if (this.modelSnapshotDirty)
            this.updateModelSnapshot();
        return this.snapshot;
    }
    updateModelSnapshot() {
        this.modelSnapshotDirty = false;
        const all = [...this.models.getModels()];#;

# --- 4. minified: same insertion ------------------------------------------------------------
s#updateModelSnapshot\(\)\{let all=\[\.\.\.this\.models\.getModels\(\)\];#invalidateModelSnapshot(){this.modelSnapshotDirty=!0}modelSnapshot(){let t=this;if(t.modelSnapshotDirty)t.updateModelSnapshot();return t.snapshot}updateModelSnapshot(){this.modelSnapshotDirty=!1;/* local patch 0015 */let all=[...this.models.getModels()];#;

# --- 5. readable: the dirty flag field ------------------------------------------------------
s#    availabilityRefreshSeq = 0;#    /* local patch 0015: when true, the model list in the snapshot is stale and rebuilt on first read. */
    modelSnapshotDirty = false;
    availabilityRefreshSeq = 0;#;

# --- 6. minified: the dirty flag field ------------------------------------------------------
s#auth:new Map\};availabilityRefreshSeq=0#auth:new Map};modelSnapshotDirty=!1;/* local patch 0015 */availabilityRefreshSeq=0#;

# --- 7a. readable: runAvailabilityRefresh consumes the invalidation --------------------------
s#        this\.snapshot = \{\n            all: \[\.\.\.this\.models\.getModels\(\)\],#        this.modelSnapshotDirty = false; /* local patch 0015: this write recomputes the model list, so it consumes the invalidation */
        this.snapshot = {
            all: [...this.models.getModels()],#;

# --- 7b. minified: runAvailabilityRefresh consumes the invalidation --------------------------
s#this\.snapshot=\{all:\[\.\.\.this\.models\.getModels\(\)\],available:\[\.\.\.available\],#this.modelSnapshotDirty=!1;/* local patch 0015 */this.snapshot={all:[...this.models.getModels()],available:[...available],#;

# --- 8a. readable: refreshProviderAvailability reads lazily ----------------------------------
s#this\.snapshot\.available\.filter\(\(model\) => model\.provider !== providerId\)#this.modelSnapshot().available.filter((model) => model.provider !== providerId)#g;

# --- 8b. minified: refreshProviderAvailability reads lazily ----------------------------------
s#this\.snapshot\.available\.filter\(model=>model\.provider!==providerId\)#this.modelSnapshot().available.filter(model=>model.provider!==providerId)#g;

# --- 8c. readable: refreshProviderAvailability consumes the invalidation ---------------------
s#            this\.snapshot = \{\n                all,\n                available: all\.flatMap#            this.modelSnapshotDirty = false; /* local patch 0015: this write recomputes the model list, so it consumes the invalidation */
            this.snapshot = {
                all,
                available: all.flatMap#;

# --- 8d. minified: refreshProviderAvailability consumes the invalidation ---------------------
s#this\.snapshot=\{all,available:all\.flatMap#this.modelSnapshotDirty=!1;/* local patch 0015 */this.snapshot={all,available:all.flatMap#;

# --- 9a. readable: getAvailable / getAvailableSnapshot read lazily ---------------------------
s#return this\.snapshot\.available;#return this.modelSnapshot().available;#g;

# --- 9b. minified: getAvailable reads lazily -------------------------------------------------
s#signal\),this\.snapshot\.available\}#signal),this.modelSnapshot().available}#;

# --- 9c. minified: getAvailableSnapshot reads lazily -----------------------------------------
s#getAvailableSnapshot\(\)\{return this\.snapshot\.available\}#getAvailableSnapshot(){return this.modelSnapshot().available}#;

# --- 10a. readable: markProvisionallyConfigured skips the filter while invalidated ------------
s#            available: this\.snapshot\.all\.filter\(\(model\) => configuredProviders\.has\(model\.provider\)\),#            /* local patch 0015: when invalidated, the read path rebuilds available from these configuredProviders — filtering here would force the walk this patch avoids. */
            available: this.modelSnapshotDirty
                ? this.snapshot.available
                : this.snapshot.all.filter((model) => configuredProviders.has(model.provider)),#;

# --- 10b. minified: markProvisionallyConfigured skips the filter while invalidated ------------
s#available:this\.snapshot\.all\.filter\(model=>configuredProviders\.has\(model\.provider\)\)#available:this.modelSnapshotDirty?this.snapshot.available:this.snapshot.all.filter(model=>configuredProviders.has(model.provider))/* local patch 0015 */#;
