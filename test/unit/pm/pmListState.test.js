'use strict';

describe('PmListState helper unit tests', () => {
    let PmListState;

    beforeAll(() => {
        global.sap = {
            ui: {
                define: (_deps, factory) => {
                    PmListState = factory();
                }
            }
        };
        require('../../../app/fiori-app/webapp/modules/pm/PmListState.js');
    });

    beforeEach(() => {
        PmListState.clearState('orders');
        PmListState.clearState('notifs');
    });

    test('formatPriorityText and formatPriorityState format consistently', () => {
        expect(PmListState.formatPriorityText('1')).toBe('1 - Very High');
        expect(PmListState.formatPriorityText('2')).toBe('2 - High');
        expect(PmListState.formatPriorityText('3')).toBe('3 - Medium');
        expect(PmListState.formatPriorityText('4')).toBe('4 - Low');
        expect(PmListState.formatPriorityText('')).toBe('—');
        expect(PmListState.formatPriorityState('1')).toBe('Error');
        expect(PmListState.formatPriorityState('2')).toBe('Warning');
        expect(PmListState.formatPriorityState('3')).toBe('Information');
        expect(PmListState.formatPriorityState('4')).toBe('None');
        expect(PmListState.formatPriorityState('')).toBe('None');
    });

    test('formatDisplayDate formats ISO dates as dd-MM-yyyy and returns em-dash for empty', () => {
        expect(PmListState.formatDisplayDate('')).toBe('—');
        expect(PmListState.formatDisplayDate(null)).toBe('—');
        expect(PmListState.formatDisplayDate('2026-12-25')).toBe('25-12-2026');
        expect(PmListState.formatDisplayDate('2026-12-25T03:39:26Z')).toBe('25-12-2026');
    });

    test('encodeODataString escapes single quotes and encodes value', () => {
        expect(PmListState.encodeODataString("O'Brien")).toBe("'O''Brien'");
        expect(PmListState.encodeODataString(' pump ')).toBe("'pump'");
    });

    test('countActiveFilters counts only non-empty values for specified keys', () => {
        expect(PmListState.countActiveFilters({ plant: '1120', priority: '2', status: 'REL' }, ['plant', 'orderType', 'priority'])).toBe(2);
        expect(PmListState.countActiveFilters({ plant: '   ', orderType: '' }, ['plant', 'orderType'])).toBe(0);
    });

    test('saveState, getState, and clearState preserve independent copies', () => {
        const filters = { status: 'REL', priority: '2' };
        PmListState.saveState('orders', { searchQuery: 'pump', pageSize: '50', currentPage: 2, filters });
        filters.status = 'MUTATED';

        const restored = PmListState.getState('orders');
        expect(restored).toEqual({
            searchQuery: 'pump',
            pageSize: '50',
            currentPage: 2,
            filters: { status: 'REL', priority: '2' }
        });
        expect(PmListState.getState('notifs')).toBeNull();

        PmListState.clearState('orders');
        expect(PmListState.getState('orders')).toBeNull();
    });
});
