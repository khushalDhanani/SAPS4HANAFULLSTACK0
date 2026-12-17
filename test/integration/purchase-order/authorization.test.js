const cds = require('@sap/cds');
const purchaseOrderAdapter = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');
const validPayload = require('../../fixtures/purchase-order/validPOPayload.json');
const purchaseOrdersFixture = require('../../fixtures/purchase-order/purchaseOrders.json');
const valueHelpsFixture = require('../../fixtures/purchase-order/valueHelps.json');
const localTokenUtil = require('../../../srv/auth/localTokenUtil');

const { POST, GET } = cds.test(__dirname + '/../../../');

describe('Security & Authorization: Purchase Order RBAC', () => {

    beforeAll(() => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'test-secret-key-po-auth-2026-padded-to-32-characters';
    });

    afterAll(() => {
        delete process.env.ENABLE_DEV_TOKEN_ISSUER;
        delete process.env.LOCAL_AUTH_SECRET;
    });

    let readFsSpy;
    let readMaintSpy;
    let createPOSpy;

    beforeEach(() => {
        readFsSpy = jest.spyOn(purchaseOrderAdapter, 'readFsData').mockImplementation(async (query) => {
            const entityName = query?.SELECT?.from?.ref?.[0] || '';
            // Read-back of the created PO by number (purchaseOrder.handler.js).
            if (JSON.stringify(query?.SELECT?.where || []).includes('4500001099')) return [{ PurchaseOrder: '4500001099' }];
            if (String(entityName).includes('DocumentTypeVH')) {
                return valueHelpsFixture.DocumentTypeVH;
            }
            return purchaseOrdersFixture;
        });

        readMaintSpy = jest.spyOn(purchaseOrderAdapter, 'readMaintData').mockImplementation(async () => {
            return valueHelpsFixture.SupplierVH;
        });

        createPOSpy = jest.spyOn(purchaseOrderAdapter, 'createPurchaseOrder').mockResolvedValue({
            PurchaseOrder: '4500001099',
            IsActiveEntity: true
        });
    });

    afterEach(() => {
        readFsSpy?.mockRestore();
        readMaintSpy?.mockRestore();
        createPOSpy?.mockRestore();
    });

    describe('Unauthenticated Access (Anonymous)', () => {
        it('should reject unauthenticated POST to createPurchaseOrder with 401 Unauthorized', async () => {
            try {
                await POST('/odata/v4/purchase-order/createPurchaseOrder', validPayload);
                throw new Error('Expected 401 Unauthorized but request succeeded');
            } catch (error) {
                expect(error.response).toBeDefined();
                expect(error.response.status).toBe(401);
            }
        });

        it('should reject unauthenticated GET to PurchaseOrders entity with 401 Unauthorized', async () => {
            try {
                await GET('/odata/v4/purchase-order/PurchaseOrders');
                throw new Error('Expected 401 Unauthorized but request succeeded');
            } catch (error) {
                expect(error.response).toBeDefined();
                expect(error.response.status).toBe(401);
            }
        });

        it('should reject unauthenticated GET to DocumentTypeVH value help with 401 Unauthorized', async () => {
            try {
                await GET('/odata/v4/purchase-order/DocumentTypeVH');
                throw new Error('Expected 401 Unauthorized but request succeeded');
            } catch (error) {
                expect(error.response).toBeDefined();
                expect(error.response.status).toBe(401);
            }
        });
    });

    describe('Viewer Role Authorization (test-viewer-1120)', () => {
        it('should allow Viewer to READ PurchaseOrders entity set', async () => {
            const { status, data } = await GET('/odata/v4/purchase-order/PurchaseOrders', {
                auth: { username: 'test-viewer-1120', password: '' }
            });

            expect(status).toBe(200);
            expect(data).toBeDefined();
            expect(data.value).toBeInstanceOf(Array);
        });

        it('should allow Viewer to READ Value Helps', async () => {
            const { status, data } = await GET('/odata/v4/purchase-order/DocumentTypeVH', {
                auth: { username: 'test-viewer-1120', password: '' }
            });

            expect(status).toBe(200);
            expect(data).toBeDefined();
        });

        it('should REJECT Viewer attempting to invoke createPurchaseOrder with 403 Forbidden', async () => {
            try {
                await POST('/odata/v4/purchase-order/createPurchaseOrder', validPayload, {
                    auth: { username: 'test-viewer-1120', password: '' }
                });
                throw new Error('Expected 403 Forbidden but request succeeded');
            } catch (error) {
                expect(error.response).toBeDefined();
                expect(error.response.status).toBe(403);
            }
        });
    });

    describe('PurchasingManager Role Authorization (khushal)', () => {
        it('should allow PurchasingManager to invoke createPurchaseOrder action', async () => {
            const { status, data } = await POST('/odata/v4/purchase-order/createPurchaseOrder', validPayload, {
                auth: { username: 'khushal', password: '' }
            });

            expect(status).toBe(200);
            expect(data).toHaveProperty('value', '4500001099');
            expect(createPOSpy).toHaveBeenCalledTimes(1);
        });

        it('should allow PurchasingManager to READ PurchaseOrders entity set', async () => {
            const { status, data } = await GET('/odata/v4/purchase-order/PurchaseOrders', {
                auth: { username: 'khushal', password: '' }
            });

            expect(status).toBe(200);
            expect(data).toBeDefined();
        });
    });

    describe('Rules in service.cds beyond PurchaseOrders and the create action', () => {
        const viewer = { auth: { username: 'test-viewer-1120', password: '' } };
        const manager = { auth: { username: 'khushal', password: '' } };

        it('should reject an unauthenticated read of PurchaseOrderItems with 401', async () => {
            await expect(GET('/odata/v4/purchase-order/PurchaseOrderItems')).rejects.toMatchObject({ response: { status: 401 } });
        });

        it('should allow a Viewer to read PurchaseOrderItems', async () => {
            const { status } = await GET('/odata/v4/purchase-order/PurchaseOrderItems', viewer);
            expect(status).toBe(200);
        });

        it('should reject an unauthenticated getSupplierDefaults call with 401', async () => {
            await expect(GET("/odata/v4/purchase-order/getSupplierDefaults(Supplier='',CompanyCode='',PurchasingOrganization='')"))
                .rejects.toMatchObject({ response: { status: 401 } });
        });

        it('should allow a Viewer to call getSupplierDefaults', async () => {
            const { status } = await GET("/odata/v4/purchase-order/getSupplierDefaults(Supplier='',CompanyCode='',PurchasingOrganization='')", viewer);
            expect(status).toBe(200);
        });

        it('should reject an unauthenticated dashboard getDashboardMetrics call with 401', async () => {
            await expect(GET('/odata/v4/dashboard/getDashboardMetrics()')).rejects.toMatchObject({ response: { status: 401 } });
        });

        it('should no longer expose getDashboardMetrics on the purchase-order service', async () => {
            await expect(GET('/odata/v4/purchase-order/getDashboardMetrics()', viewer)).rejects.toMatchObject({ response: { status: 404 } });
        });

        it('should refuse a write to the @readonly PurchaseOrders entity even for a PurchasingManager', async () => {
            await expect(POST('/odata/v4/purchase-order/PurchaseOrders', { PurchaseOrder: '4500009999' }, manager))
                .rejects.toMatchObject({ response: { status: 405 } });
        });
    });

    describe('Local Development Bearer Token Authorization (JWT with XSUAA Claims)', () => {
        it('should allow PurchasingManager Bearer token to invoke createPurchaseOrder', async () => {
            const token = localTokenUtil.issueToken('KHUSHAL', ['PurchasingManager', 'Viewer']).token;
            const { status, data } = await POST('/odata/v4/purchase-order/createPurchaseOrder', validPayload, {
                headers: { authorization: 'Bearer ' + token }
            });

            expect(status).toBe(200);
            expect(data).toHaveProperty('value', '4500001099');
            expect(createPOSpy).toHaveBeenCalledTimes(1);
        });

        it('should REJECT Viewer Bearer token attempting to invoke createPurchaseOrder with 403 Forbidden', async () => {
            const token = localTokenUtil.issueToken('bob_local', ['Viewer']).token;
            try {
                await POST('/odata/v4/purchase-order/createPurchaseOrder', validPayload, {
                    headers: { authorization: 'Bearer ' + token }
                });
                throw new Error('Expected 403 Forbidden but request succeeded');
            } catch (error) {
                expect(error.response).toBeDefined();
                expect(error.response.status).toBe(403);
            }
        });

        it('should allow Viewer Bearer token to READ PurchaseOrders entity set', async () => {
            const token = localTokenUtil.issueToken('bob_local', ['Viewer']).token;
            const { status, data } = await GET('/odata/v4/purchase-order/PurchaseOrders', {
                headers: { authorization: 'Bearer ' + token }
            });

            expect(status).toBe(200);
            expect(data).toBeDefined();
            expect(data.value).toBeInstanceOf(Array);
        });

        it('should reject malformed or invalid Bearer token with 401 Unauthorized', async () => {
            try {
                await POST('/odata/v4/purchase-order/createPurchaseOrder', validPayload, {
                    headers: { authorization: 'Bearer invalid.token.payload' }
                });
                throw new Error('Expected 401 Unauthorized but request succeeded');
            } catch (error) {
                expect(error.response).toBeDefined();
                expect(error.response.status).toBe(401);
            }
        });
    });
});
