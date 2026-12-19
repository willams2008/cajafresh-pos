/**
 * src/main/payment-sms.js
 * Parser universal de SMS/notificaciones de Pago Móvil (Venezuela),
 * deduplicador con ventana acotada, validador de webhook por túnel y selector de IP LAN.
 */

'use strict';

const BANK_KEYWORDS = {
    'BANESCO': 'Banesco',
    'VENEZUELA': 'BDV',
    'BDV': 'BDV',
    'MERCANTIL': 'Mercantil',
    'PROVINCIAL': 'Provincial',
    'BBVA': 'Provincial',
    'BANCARIBE': 'Bancaribe',
    'BNC': 'BNC',
    'BANCAMIGA': 'Bancamiga',
    'BANPLUS': 'Banplus',
    'TESORO': 'B. Tesoro',
    'BICENTENARIO': 'Bicentenario',
    'PLAZA': 'B. Plaza',
    'ACTIVO': 'B. Activo',
    'EXTERIOR': 'B. Exterior',
    'CARONI': 'B. Caroní',
    'AGRICOLA': 'B. Agrícola',
    'SOFITASA': 'Sofitasa',
    'VENEZOLANO DE CREDITO': 'VDC',
    'RESERVA': 'B. Reserva',
    'DEL SUR': 'Del Sur'
};

function parseFlexibleAmount(rawStr) {
    if (!rawStr) return 0;
    const s = String(rawStr).trim();
    const hasComma = s.includes(',');
    const hasDot = s.includes('.');

    let normalized = s;
    if (hasComma && hasDot) {
        if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
            // Formato VE: 1.250,50
            normalized = s.replace(/\./g, '').replace(',', '.');
        } else {
            // Formato US: 1,250.50
            normalized = s.replace(/,/g, '');
        }
    } else if (hasComma) {
        // Si tiene formato de miles (ej. 1,500 o 1,234,567) eliminar comas; si tiene 1-2 decimales (ej. 45,50) convertir a punto
        if (/^\d{1,3}(,\d{3})+$/.test(s)) {
            normalized = s.replace(/,/g, '');
        } else {
            normalized = s.replace(',', '.');
        }
    }

    const num = parseFloat(normalized);
    return Number.isFinite(num) && num > 0 ? num : 0;
}

function parseSMSPayment(text, from) {
    if (!text) return null;

    const cleanText = String(text).replace(/\s+/g, ' ').trim();
    const uppercaseText = cleanText.toUpperCase();

    let amount = 0;
    let matchedAmountRaw = '';
    let reference = '---';
    let bank = 'Desconocido';

    // 1. Extractor de monto (soporta Bs 1.250,00 / Bs 1,250.00 / Bs. 450.50 / Monto: 80,00)
    const amountRegex = /(?:BS\.?|VES|MONTO(?:\s?DE)?|CANTIDAD(?:\s?DE)?|SUMA(?:\s?DE)?)\s*:?\s*([\d.,]+(?:[.,]\d{2}))/i;
    const amountMatch = cleanText.match(amountRegex);

    if (amountMatch) {
        matchedAmountRaw = amountMatch[1];
        amount = parseFlexibleAmount(matchedAmountRaw);
    } else {
        const fallbackAmountRegex = /(?:^|\s)(\d{1,3}(?:[.,]\d{3})*[.,]\d{2})(?:\s|$)/;
        const fallbackMatch = cleanText.match(fallbackAmountRegex);
        if (fallbackMatch) {
            matchedAmountRaw = fallbackMatch[1];
            amount = parseFlexibleAmount(matchedAmountRaw);
        }
    }

    // 2. Extractor de referencia (preserva ceros iniciales ej. 0000120042 y soporta tildes/abreviaturas)
    const refRegex = /(?:REF\.?|REFERENCIA|CONFIRMACI[OÓ]N|OPERACI[OÓ]N(?:\s+NRO\.?)?|NRO\.?|#)\s*:?\s*(\d{6,14})/i;
    const refMatch = cleanText.match(refRegex);

    if (refMatch) {
        reference = refMatch[1].trim();
    } else {
        const fallbackRefRegex = /(?:\s|^)(\d{6,14})(?:\s|$)/g;
        const amountDigits = matchedAmountRaw ? matchedAmountRaw.replace(/\D/g, '') : '';
        let m;
        while ((m = fallbackRefRegex.exec(cleanText)) !== null) {
            if (m[1] !== amountDigits) {
                reference = m[1];
                break;
            }
        }
    }

    // 3. Banco emisor
    for (const key in BANK_KEYWORDS) {
        if (uppercaseText.includes(key)) {
            bank = BANK_KEYWORDS[key];
            break;
        }
    }
    if (bank === 'Desconocido' && from) {
        bank = String(from).trim();
    }

    if (amount > 0 && reference !== '---') {
        return {
            bank,
            amount,
            reference,
            last4: reference.slice(-4).padStart(4, '0'),
            rawText: text
        };
    }
    return null;
}

function createDuplicatePaymentTracker(maxSize = 100) {
    const limit = Number(maxSize) > 0 ? Number(maxSize) : 100;
    const processedRefs = new Set();

    function isDuplicatePayment(ref) {
        const cleanRef = ref ? String(ref).trim() : '';
        if (!cleanRef || cleanRef === '---') return false;
        if (processedRefs.has(cleanRef)) return true;

        processedRefs.add(cleanRef);
        if (processedRefs.size > limit) {
            const oldest = processedRefs.values().next().value;
            processedRefs.delete(oldest);
        }
        return false;
    }

    return {
        isDuplicatePayment,
        _set: processedRefs
    };
}

function validateWebhookTunnelAuth(req, expectedSecret) {
    const headers = (req && req.headers) || {};
    const body = (req && req.body) || {};
    const viaTunnel = Boolean(
        headers['cf-connecting-ip'] ||
        headers['x-forwarded-for'] ||
        headers['x-forwarded-host']
    );
    if (!viaTunnel) {
        return { allowed: true, viaTunnel: false };
    }
    const expected = String(expectedSecret || '').trim();
    const provided = String(headers['x-webhook-secret'] || body.secret || '').trim();
    if (!expected || provided !== expected) {
        return {
            allowed: false,
            viaTunnel: true,
            status: 403,
            message: 'Secreto de webhook inválido o no configurado'
        };
    }
    return { allowed: true, viaTunnel: true };
}

function selectPreferredLocalIP(interfaces) {
    const ifaces = interfaces || {};
    let fallbackIP = 'localhost';
    for (const devName of Object.keys(ifaces)) {
        const list = ifaces[devName] || [];
        for (let i = 0; i < list.length; i++) {
            const alias = list[i];
            if (alias && alias.family === 'IPv4' && alias.address !== '127.0.0.1' && !alias.internal) {
                if (String(alias.address).startsWith('192.168.')) {
                    return alias.address;
                }
                fallbackIP = alias.address;
            }
        }
    }
    return fallbackIP;
}

module.exports = {
    parseSMSPayment,
    parseFlexibleAmount,
    createDuplicatePaymentTracker,
    validateWebhookTunnelAuth,
    selectPreferredLocalIP
};
