'use strict';

/**
 * Translates verified SAP BAPIRET2 messages (inspected live in DS4CLNT220 T100 on 2027-01-01)
 * into clear, actionable business messages while preserving raw technical details in structured logs.
 *
 * Unmapped SAP messages are passed through verbatim — genuine errors are never suppressed.
 */

const text = (value) => String(value ?? '').trim();
const code = (value) => {
    const s = text(value);
    return /^\d+$/.test(s) ? (s.replace(/^0+/, '') || '0') : s;
};
const keyOf = (m) => `${text(m.id).toUpperCase()} ${text(m.number)}`;

// Verified live in DS4CLNT220 T100 (READ-ONLY, 2027-01-01).
const TRANSLATORS = Object.freeze({
    // M3 352: "Material & in SLoc & of plant & not maintained"
    'M3 352': (m) => `Material ${code(m.v1)} is not maintained for storage location ${text(m.v2)} in plant ${text(m.v3)}. Extend the material to that storage location in SAP (or choose a different storage location).`,
    // M3 206: "Material & does not exist in storage location & of plant &"
    'M3 206': (m) => `Material ${code(m.v1)} is not maintained for storage location ${text(m.v2)} in plant ${text(m.v3)}. Extend the material to that storage location in SAP (or choose a different storage location).`,
    // M7 238: "Storage location & for material & plant & valuation type & does not exist"
    'M7 238': (m) => `Material ${code(m.v2)} is not maintained for storage location ${text(m.v1)} in plant ${text(m.v3)}${text(m.v4) ? ` (valuation type ${text(m.v4)})` : ''}. Extend the material to that storage location in SAP (or choose a different storage location).`,
    // M3 757: "Material for plant & storage location & does not exist"
    'M3 757': (m) => `Material is not maintained for storage location ${text(m.v2)} in plant ${text(m.v1)}. Extend the material to that storage location in SAP (or choose a different storage location).`,
    // M3 351: "Material & not maintained in plant &"
    'M3 351': (m) => `Material ${code(m.v1)} is not maintained in plant ${text(m.v2)}. Extend the material master to plant ${text(m.v2)} in SAP.`,
    // M3 354: "Valuation & & not maintained for material &"
    'M3 354': (m) => `Accounting/valuation data is missing for material ${code(m.v3)} in valuation area ${text(m.v1)}. Ask the material master/finance team to maintain the accounting view in SAP.`,
    // M3 058: "Required data for material & does not exist in valuation area &"
    'M3 058': (m) => `Accounting/valuation data is missing for material ${code(m.v1)} in valuation area ${text(m.v2)}. Ask the material master/finance team to maintain the accounting view in SAP.`,
    // M7 078: "No valuation record found for & &"
    'M7 078': (m) => `Accounting/valuation data is missing for material ${code(m.v1)} in valuation area ${text(m.v2)}. Ask the material master/finance team to maintain the accounting view in SAP.`,
    // M7 232: "Maintain the valuation class in the material master first"
    'M7 232': () => 'Material valuation class is missing. Ask the material master/finance team to maintain the accounting view in SAP.',
    // M7 249: "You do not have authorization for this transaction in storage location &"
    'M7 249': (m) => `You do not have SAP authorization for storage location ${text(m.v1)}. Contact your SAP security administrator.`,
    // M3 305: "The material & does not exist or is not activated"
    'M3 305': (m) => `Material ${code(m.v1)} does not exist or is not activated in SAP.`,
    // M3 353: "Unit of measure & not maintained for material &"
    'M3 353': (m) => `Unit of measure ${text(m.v1)} is not maintained for material ${code(m.v2)}.`,
    // BAPI 001: "No instance of object type &1 has been created. External reference: &4"
    'BAPI 001': (m) => {
        const obj = text(m.v1);
        return obj === 'BUS2093'
            ? 'SAP could not create the reservation (BUS2093). Check the material, plant, and storage location master data and try again.'
            : `SAP could not create the ${obj || 'requested'} object. Check the input and master data and try again.`;
    }
});

// Consequential wrapper messages suppressed from user-facing output when a root-cause error exists.
const CONSEQUENTIAL_KEYS = new Set(['BAPI 001']);

/**
 * Translates SAP BAPIRET2 error messages into a deduplicated, root-cause-first user message.
 * Logs raw messages with IDs, numbers, and variables via `log.error` when `log` is provided.
 *
 * @param {{ errors?: Array<object>, all?: Array<object> }} ret - output of classifyBapiReturn()
 * @param {{ fallback?: string, log?: { error: Function }, context?: string }} [options]
 * @returns {string}
 */
function translateBapiErrors(ret, options = {}) {
    const errors = Array.isArray(ret?.errors) ? ret.errors : [];
    const fallback = options.fallback || 'SAP rejected the request.';

    if (options.log && typeof options.log.error === 'function' && (errors.length || (ret?.all || []).length)) {
        options.log.error(`${options.context || 'SAP BAPI error'}: ${JSON.stringify(ret.all || errors)}`);
    }

    if (!errors.length) return fallback;

    const rootCauseErrors = errors.filter((m) => !CONSEQUENTIAL_KEYS.has(keyOf(m)));
    const targetErrors = rootCauseErrors.length > 0 ? rootCauseErrors : errors;

    const translated = targetErrors.map((m) => {
        const fn = TRANSLATORS[keyOf(m)];
        if (fn && (m.v1 || m.v2 || m.v3 || m.v4 || keyOf(m) === 'M7 232' || keyOf(m) === 'BAPI 001')) {
            return fn(m);
        }
        return text(m.message);
    }).filter(Boolean);

    const unique = [...new Set(translated)];
    return unique.length > 0 ? unique.join('; ') : fallback;
}

module.exports = { translateBapiErrors, TRANSLATORS, CONSEQUENTIAL_KEYS };
