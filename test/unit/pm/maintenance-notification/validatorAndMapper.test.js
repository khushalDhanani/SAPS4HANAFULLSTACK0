'use strict';

const { validateCreateNotification } = require('../../../../srv/integration/s4hana/pm/maintenance-notification/validator');
const {
    buildLongTextRows,
    mapCreateInputToBapi,
    classifyBapiReturn,
    mapHeaderExportToDomain
} = require('../../../../srv/integration/s4hana/pm/maintenance-notification/mapper');

describe('PM Notification Validator & Mapper', () => {
    test('rejects CS or unknown notification types (PM only)', () => {
        expect(() => validateCreateNotification({ notificationType: 'S1', description: 'CS test' }))
            .toThrow(/Unsupported PM notificationType/);
        expect(() => validateCreateNotification({ notificationType: '', description: 'Missing type' }))
            .toThrow(/notificationType is required/);
    });

    test('validates required description and DDIC field limits', () => {
        expect(() => validateCreateNotification({ notificationType: 'M1', description: '' }))
            .toThrow(/description is required/);
        expect(() => validateCreateNotification({ notificationType: 'M1', description: 'A'.repeat(41) }))
            .toThrow(/SHORT_TEXT limit of 40/);
        expect(() => validateCreateNotification({ notificationType: 'M1', description: 'Valid', plant: '1120', equipment: '10000025', priority: '9' }))
            .toThrow(/Invalid priority/);
        expect(() => validateCreateNotification({ notificationType: 'M1', description: 'Valid', plant: '1120', equipment: 'E'.repeat(19) }))
            .toThrow(/equipment exceeds 18 characters/);
        expect(() => validateCreateNotification({ notificationType: 'M1', description: 'Valid', plant: '1120', functionalLocation: 'F'.repeat(31) }))
            .toThrow(/functionalLocation exceeds 30 characters/);
        expect(() => validateCreateNotification({ notificationType: 'M1', description: 'Valid', equipment: '10000025' }))
            .toThrow(/plant .* is required/);
        expect(() => validateCreateNotification({ notificationType: 'M1', description: 'Valid', plant: '1120' }))
            .toThrow(/Either equipment or functionalLocation is required/);
    });

    test('normalizes valid PM payload and maps plant to PLANPLANT and MAINTPLANT', () => {
        const normalized = validateCreateNotification({
            notificationType: 'm1',
            description: 'Pump motor vibration detected',
            plant: '1120',
            equipment: '10000025',
            functionalLocation: '1120-p08-1',
            priority: '2',
            reportedBy: 'khushal',
            breakdown: true,
            longText: 'Line 1\n' + 'X'.repeat(140),
            items: [{ description: 'Bearing noise', damageCodeGroup: 'PM01', damageCode: '0001' }],
            causes: [{ causeText: 'Worn bearing', causeCodeGroup: 'PM02', causeCode: '0002' }],
            activities: [{ actText: 'Inspected motor' }],
            tasks: [{ taskText: 'Replace bearing', partnerRole: 'VU', partner: 'USER1' }],
            partners: [{ partnerRole: 'VU', partner: 'USER1' }]
        });

        const bapi = mapCreateInputToBapi(normalized);
        expect(bapi.NOTIF_TYPE).toBe('M1');
        expect(bapi.NOTIFHEADER).toEqual({
            SHORT_TEXT: 'Pump motor vibration detected',
            EQUIPMENT: '10000025',
            FUNCT_LOC: '1120-P08-1',
            PRIORITY: '2',
            PLANPLANT: '1120',
            MAINTPLANT: '1120',
            REPORTEDBY: 'KHUSHAL',
            BREAKDOWN: 'X'
        });
        expect(bapi.NOTIFHEADER.PLANT).toBeUndefined();
        expect(bapi.LONGTEXTS).toHaveLength(3);
        expect(bapi.LONGTEXTS[1].TEXT_LINE).toHaveLength(132);
        expect(bapi.LONGTEXTS[2].TEXT_LINE).toHaveLength(8);
        expect(bapi.NOTITEM[0].DESCRIPT).toBe('Bearing noise');
        expect(bapi.NOTIFCAUS[0].CAUSETEXT).toBe('Worn bearing');
        expect(bapi.NOTIFACTV[0].ACTTEXT).toBe('Inspected motor');
        expect(bapi.NOTIFTASK[0].TASK_TEXT).toBe('Replace bearing');
        expect(bapi.NOTIFPARTNR[0]).toEqual({ REFOBJECTKEY: '00000000', PARTN_ROLE: 'VU', PARTNER: 'USER1' });
    });

    test('buildLongTextRows handles empty and multiline text', () => {
        expect(buildLongTextRows('')).toEqual([]);
        expect(buildLongTextRows('Hello\r\n\r\nWorld')).toHaveLength(3);
    });

    test('classifyBapiReturn separates errors, warnings, and info messages', () => {
        const res = classifyBapiReturn([
            { TYPE: 'S', ID: 'IM', NUMBER: '001', MESSAGE: 'Saved' },
            { TYPE: 'W', ID: 'IM', NUMBER: '002', MESSAGE: 'Warning msg' },
            { TYPE: 'E', ID: 'IM', NUMBER: '003', MESSAGE: 'Invalid equipment' }
        ]);
        expect(res.hasFailure).toBe(true);
        expect(res.hasSystemAbort).toBe(false);
        expect(res.errors).toHaveLength(1);
        expect(res.warnings).toHaveLength(1);
        expect(res.infos).toHaveLength(1);
    });

    test('mapHeaderExportToDomain maps BAPI2080_NOTHDRE cleanly', () => {
        expect(mapHeaderExportToDomain(null)).toBeNull();
        expect(mapHeaderExportToDomain({
            NOTIF_NO: '000010000123',
            NOTIF_TYPE: 'M1',
            SHORT_TEXT: 'Test',
            PLANPLANT: '1120',
            MAINTPLANT: '1120'
        })).toMatchObject({
            notificationNumber: '000010000123',
            notificationType: 'M1',
            planningPlant: '1120',
            maintenancePlant: '1120'
        });
    });

    test('validates malfunctionStartDate, malfunctionStartTime, breakdownIndicator & configurable mandatory fields', () => {
        expect(() => validateCreateNotification({
            notificationType: 'M1',
            description: 'Bad date',
            plant: '1120',
            equipment: '10000025',
            malfunctionStartDate: '2026-02-30'
        })).toThrow(/not a valid calendar date/);

        expect(() => validateCreateNotification({
            notificationType: 'M1',
            description: 'Bad time',
            plant: '1120',
            equipment: '10000025',
            malfunctionStartTime: '25:00:00'
        })).toThrow(/not a valid time/);

        expect(() => validateCreateNotification(
            { notificationType: 'M1', description: 'Missing priority', plant: '1120', equipment: '10000025' },
            { requiredFields: ['priority'] }
        )).toThrow(/priority is required by configured PM notification policy/);

        // Accepts equipment alone without functionalLocation, and maps date/time/breakdownIndicator
        const valid = validateCreateNotification({
            notificationType: 'M1',
            description: 'Pump vibration',
            equipment: '10000025',
            maintenancePlant: '1120',
            malfunctionStartDate: '2026-12-03',
            malfunctionStartTime: '09:30:00',
            breakdownIndicator: true
        }, { requiredFields: ['maintenancePlant'] });

        const bapi = mapCreateInputToBapi(valid);
        expect(bapi.NOTIFHEADER.STRMLFNDATE).toBe('20261203');
        expect(bapi.NOTIFHEADER.STRMLFNTIME).toBe('093000');
        expect(bapi.NOTIFHEADER.BREAKDOWN).toBe('X');
        expect(bapi.NOTIFHEADER.EQUIPMENT).toBe('10000025');
        expect(bapi.NOTIFHEADER.FUNCT_LOC).toBeUndefined();
    });
});
