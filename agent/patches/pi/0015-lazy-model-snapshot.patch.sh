#!/bin/sh
# Every register/unregister call on ModelRuntime ended with updateModelSnapshot(), a
# synchronous walk over every provider's getModels(): N registrations cost N full catalog
# walks. Measured on pi 1.8.0 (2026-12-03, load 20-60): a 138 ms burst for the 35 Phase-1
# legacy registrations pi-fallback-provider runs when the root session loads, and 66-90 ms
# for the 36 native registrations of one session_start. Patch 0010 coalesced the refresh,
# not this snapshot.
#
# This patch makes registrations invalidate the snapshot instead: the walk runs once on the
# first read of the model list (modelSnapshot()). Only all/available are invalidated;
# configuredProviders, storedProviders and auth stay current. The wholesale availability
# writes (runAvailabilityRefresh, refreshProviderAvailability) recompute the model list
# themselves, so they consume the invalidation — otherwise the first read would rebuild
# again and overwrite precise availability with the coarser configuredProviders filter.
# markProvisionallyConfigured skips its available filter while invalidated: the read path
# rebuilds from the configuredProviders it just wrote, and filtering there would force one
# walk per registration, exactly what the invalidation exists to avoid. End state is
# unchanged for every interleaving: reads always rebuild from current providers and current
# configuredProviders, what the eager chain would have produced by the time of the read.
PATCH_ID="0015-lazy-model-snapshot"
PATCH_TITLE="Build the model snapshot lazily on first read instead of once per registration"
PATCH_UPSTREAM="none yet (to file on earendil-works/pi; related: #12807 for the coalesced refresh)"
PATCH_REMOVE_WHEN="upstream stops rebuilding the whole model snapshot synchronously inside registerNativeProvider/registerProvider/unregisterProvider/registerVirtualModel/unregisterVirtualModel (e.g. invalidates and rebuilds on read, or batches registrations); then delete this file"

PATCH_FILES="dist/core/model-runtime.js dist/bundle/chunks/*.js"

# PATCH_PROBE: the method name is never minified and survives in every form (unpatched,
# patched, minified) because the patched form keeps updateModelSnapshot() as the builder.
PATCH_PROBE="updateModelSnapshot"
# Unpatched both forms still call this.updateModelSnapshot() at the registration sites.
# The patched readable form keeps exactly one occurrence inside modelSnapshot(), so
# PATCHED_RE (checked first) is what settles the state.
UNPATCHED_RE='this\.updateModelSnapshot\(\)'
PATCHED_RE='modelSnapshotDirty'

PATCH_PERL=$(patch_asset .pl) || return 1
