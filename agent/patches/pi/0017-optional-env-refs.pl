# local patch 0017 — optional env refs (dollar-brace NAME?). perl -0pi substitution program (slurp mode).
# Semantics, held equal to pc-tenant pc-agentd mcp.ts fillEntrySecrets:
#   dollar-brace NAME with a trailing ? is an optional reference: when NAME is unset the value is
#   not an error and the literal text is never sent. In a header, an unresolved optional ref omits
#   the WHOLE header ("Authorization: Bearer \$...?" -> no Authorization header, so the server runs
#   its anonymous tier); elsewhere it resolves to "". A required ref is unchanged: a missing NAME
#   still throws.
# Both the readable dist/core file and the CLI minified bundle chunk carry the resolver, so each
# substitution has two forms. PATCHED_RE ('local patch 0017') lands with the parse substitution.

# --- 1a. readable: parse the optional marker ------------------------------------------------
s#            const name = config\.slice\(dollarIndex \+ 2, endIndex\);\n            if \(ENV_VAR_NAME_RE\.test\(name\)\) \{\n                parts\.push\(\{ type: "env", name \}\);\n            \}#            const rawName = config.slice(dollarIndex + 2, endIndex);\n            /* local patch 0017: optional env ref */\n            const optional = rawName.endsWith("?");\n            const name = optional ? rawName.slice(0, -1) : rawName;\n            if (ENV_VAR_NAME_RE.test(name)) {\n                parts.push(optional ? { type: "env", name, optional: true } : { type: "env", name });\n            }#;

# --- 1b. minified: parse the optional marker -------------------------------------------------
s#let name=config\.slice\(dollarIndex\+2,endIndex\);ENV_VAR_NAME_RE\.test\(name\)\?parts\.push\(\{type:"env",name\}\):appendLiteral\(parts,config\.slice\(dollarIndex,endIndex\+1\)\)#let rawName=config.slice(dollarIndex+2,endIndex),optional=rawName.endsWith("?"),name=optional?rawName.slice(0,-1):rawName;/* local patch 0017 */ENV_VAR_NAME_RE.test(name)?parts.push(optional?{type:"env",name,optional:!0}:{type:"env",name}):appendLiteral(parts,config.slice(dollarIndex,endIndex+1))#;

# --- 2a. readable: optional names are not "missing" -----------------------------------------
s#        if \(part\.type !== "env" \|\| names\.includes\(part\.name\)\)\n            continue;#        if (part.type !== "env" || part.optional || names.includes(part.name))\n            continue;#;

# --- 2b. minified: optional names are not "missing" -----------------------------------------
s#part\.type!=="env"\|\|names\.includes\(part\.name\)\|\|names\.push\(part\.name\)#part.type!=="env"||part.optional||names.includes(part.name)||names.push(part.name)#;

# --- 3a. readable: an unresolved optional part resolves to "" -------------------------------
s#        const envValue = resolveEnvConfigValue\(part\.name, env\);\n        if \(envValue === undefined\)\n            return undefined;\n        resolved \+= envValue;#        const envValue = resolveEnvConfigValue(part.name, env);\n        if (envValue === undefined) {\n            if (part.optional)\n                continue;\n            return undefined;\n        }\n        resolved += envValue;#;

# --- 3b. minified: an unresolved optional part resolves to "" -------------------------------
s#if\(envValue===void 0\)return;resolved\+=envValue#if(envValue===void 0){if(part.optional)continue;return}resolved+=envValue#;

# --- 4a. readable: the helper + resolveHeadersOrThrow omits an unresolved-optional header ---
s#export function resolveHeadersOrThrow\(headers, description, env\) \{\n    if \(!headers\)\n        return undefined;\n    const resolved = \{\};\n    for \(const \[key, value\] of Object\.entries\(headers\)\) \{\n        resolved\[key\] = resolveConfigValueOrThrow\(value, `\$\{description\} header "\$\{key\}"`, env\);\n    \}\n    return Object\.keys\(resolved\)\.length > 0 \? resolved : undefined;\n\}#/* local patch 0017: a header whose template names an optional env var that is unset is omitted whole. */\nfunction templateOptionalUnresolved(parts, env) {\n    for (const part of parts) {\n        if (part.type === "env" && part.optional && resolveEnvConfigValue(part.name, env) === undefined)\n            return true;\n    }\n    return false;\n}\nexport function resolveHeadersOrThrow(headers, description, env) {\n    if (!headers)\n        return undefined;\n    const resolved = {};\n    for (const [key, value] of Object.entries(headers)) {\n        const reference = parseConfigValueReference(value);\n        if (reference.type === "template" && templateOptionalUnresolved(reference.parts, env))\n            continue;\n        resolved[key] = resolveConfigValueOrThrow(value, `\$\{description\} header "\$\{key\}"`, env);\n    }\n    return Object.keys(resolved).length > 0 ? resolved : undefined;\n}#;

# --- 4b. minified: the helper + resolveHeadersOrThrow omits an unresolved-optional header ----
s#function resolveHeadersOrThrow\(headers,description,env\)\{if\(!headers\)return;let resolved=\{\};for\(let\[key,value\]of Object\.entries\(headers\)\)resolved\[key\]=resolveConfigValueOrThrow\(value,`\$\{description\} header "\$\{key\}"`,env\);return Object\.keys\(resolved\)\.length>0\?resolved:void 0\}#function templateOptionalUnresolved(parts,env){for(let part of parts)if(part.type==="env"\&\&part.optional\&\&resolveEnvConfigValue(part.name,env)===void 0)return!0;return!1}/* local patch 0017 */function resolveHeadersOrThrow(headers,description,env){if(!headers)return;let resolved={};for(let[key,value]of Object.entries(headers)){let reference=parseConfigValueReference(value);if(reference.type==="template"\&\&templateOptionalUnresolved(reference.parts,env))continue;resolved[key]=resolveConfigValueOrThrow(value,`\$\{description\} header "\$\{key\}"`,env)}return Object.keys(resolved).length>0?resolved:void 0}#;

# --- 5a. readable: resolveHeaders (non-throwing) omits the same header ----------------------
s#    for \(const \[key, value\] of Object\.entries\(headers\)\) \{\n        const resolvedValue = resolveConfigValue\(value, env\);\n        if \(resolvedValue\) \{\n            resolved\[key\] = resolvedValue;\n        \}\n    \}#    for (const [key, value] of Object.entries(headers)) {\n        const reference = parseConfigValueReference(value);\n        if (reference.type === "template" && templateOptionalUnresolved(reference.parts, env))\n            continue;\n        const resolvedValue = resolveConfigValue(value, env);\n        if (resolvedValue) {\n            resolved[key] = resolvedValue;\n        }\n    }#;
