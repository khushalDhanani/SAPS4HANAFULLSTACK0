const { extractS4ErrorMessage, mapS4Error } = require('../../srv/integration/s4hana/S4ErrorMapper');
const s4Errors = require('../fixtures/purchase-order/s4ErrorResponses.json');

describe('Unit: Error Mapping', () => {

    describe('extractS4ErrorMessage', () => {
        it('should extract message from innererror.errordetails array', () => {
            const mockError = {
                response: {
                    data: s4Errors.addressIncompleteError
                }
            };

            const result = extractS4ErrorMessage(mockError);
            expect(result).toBe('Address is incomplete. Please enter country/region.; Enter Plant');
        });

        it('should extract simple OData error.message.value', () => {
            const mockError = {
                response: {
                    data: s4Errors.simpleError
                }
            };

            const result = extractS4ErrorMessage(mockError);
            expect(result).toBe('Supplier 10300001 is blocked for purchasing organization 1010');
        });

        it('should parse JSON embedded in error.message string', () => {
            const embeddedJson = JSON.stringify(s4Errors.addressIncompleteError);
            const mockError = new Error(`Request failed with status code 400: ${embeddedJson}`);

            const result = extractS4ErrorMessage(mockError);
            expect(result).toBe('Address is incomplete. Please enter country/region.; Enter Plant');
        });

        it('should isolate error severity messages and omit warnings when errors are present', () => {
            const mixedError = {
                response: {
                    data: {
                        error: {
                            code: 'MEPO/002',
                            message: { value: 'PO header data still faulty' },
                            innererror: {
                                errordetails: [
                                    { code: 'MEPO/002', message: 'PO header data still faulty', severity: 'error' },
                                    { code: '06/028', message: 'Payment term AT01 not defined', severity: 'error' },
                                    { code: 'ME/040', message: 'Can delivery date be met?', severity: 'warning' },
                                    { code: '06/207', message: 'Effective price is 160.00 INR, material price is 1,500.00 INR', severity: 'warning' },
                                    { code: 'ME/083', message: 'Enter Requester, customer', severity: 'warning' },
                                    { code: 'ME/083', message: 'Enter Reason for ordering, customer', severity: 'warning' }
                                ]
                            }
                        }
                    }
                }
            };

            const result = extractS4ErrorMessage(mixedError);
            expect(result).toBe('PO header data still faulty; Payment term AT01 not defined');
        });

        it('should fall back to standard error.message when no OData format is present', () => {
            const standardError = new Error('Network timeout connecting to Gateway');
            expect(extractS4ErrorMessage(standardError)).toBe('Network timeout connecting to Gateway');
        });

        it('should handle null or undefined error gracefully', () => {
            expect(extractS4ErrorMessage(null)).toBe('Unknown error occurred during S/4HANA operation');
            expect(extractS4ErrorMessage(undefined)).toBe('Unknown error occurred during S/4HANA operation');
        });
    });

    describe('mapS4Error (Semantic HTTP Status Code Classification)', () => {
        it('should map SAP business validation errors to HTTP 422 Unprocessable Entity', () => {
            const validationError = {
                response: {
                    status: 400,
                    data: s4Errors.addressIncompleteError
                }
            };
            const mapped = mapS4Error(validationError);
            expect(mapped.status).toBe(422);
            expect(mapped.message).toContain('Address is incomplete');
            expect(mapped.code).toBe('AM/216');
        });

        it('should map blocked supplier or plant validation to HTTP 422', () => {
            const supplierError = {
                response: {
                    status: 400,
                    data: s4Errors.simpleError
                }
            };
            const mapped = mapS4Error(supplierError);
            expect(mapped.status).toBe(422);
            expect(mapped.message).toContain('Supplier 10300001 is blocked');
        });

        it('should map authentication failures to HTTP 401 Unauthorized', () => {
            const authError = {
                response: {
                    status: 401,
                    data: { error: { message: { value: 'Authentication failed for destination user' } } }
                }
            };
            const mapped = mapS4Error(authError);
            expect(mapped.status).toBe(401);
            expect(mapped.message).toContain('Authentication failed');
        });

        it('should map authorization failures to HTTP 403 Forbidden', () => {
            const authzError = {
                response: {
                    status: 403,
                    data: {
                        error: {
                            code: '/IWBEP/CX_MGW_NOT_AUTHORIZED',
                            message: { value: 'No authorization to create purchase orders' }
                        }
                    }
                }
            };
            const mapped = mapS4Error(authzError);
            expect(mapped.status).toBe(403);
            expect(mapped.message).toContain('No authorization');
        });

        it('explains an HTTP 403 without SAP text as a missing SAP authorization, not as a raw HTTP error', () => {
            const { SAP_NOT_AUTHORIZED_MESSAGE } = require('../../srv/integration/s4hana/S4ErrorMapper');
            for (const data of [undefined, '<html><body>Forbidden</body></html>', {}]) {
                const raw = Object.assign(new Error('Request failed with status code 403'), { response: { status: 403, data } });
                const mapped = mapS4Error(raw);
                expect(mapped.status).toBe(403);
                expect(mapped.message).toBe(SAP_NOT_AUTHORIZED_MESSAGE);
                expect(mapped.message).not.toContain('unavailable');
            }
        });

        it('should map missing resource errors to HTTP 404 Not Found', () => {
            const notFoundError = {
                response: {
                    status: 404,
                    data: { error: { message: { value: 'Material TG11 does not exist in system' } } }
                }
            };
            const mapped = mapS4Error(notFoundError);
            expect(mapped.status).toBe(404);
        });

        it('should map locking and enqueue conflicts to HTTP 409 Conflict', () => {
            const lockError = {
                response: {
                    status: 409,
                    data: { error: { message: { value: 'Purchasing document is locked by user CB9980000001' } } }
                }
            };
            const mapped = mapS4Error(lockError);
            expect(mapped.status).toBe(409);
        });

        it('should map network disconnects and connection refused to HTTP 503 Service Unavailable', () => {
            const connError = new Error('connect ECONNREFUSED 10.0.0.1:443');
            connError.code = 'ECONNREFUSED';

            const mapped = mapS4Error(connError);
            expect(mapped.status).toBe(503);
            expect(mapped.message).toContain('ECONNREFUSED');
        });

        it('should map bad gateway and timeout errors to HTTP 502 Bad Gateway', () => {
            const gatewayError = {
                response: {
                    status: 502,
                    data: { error: { message: { value: 'Gateway Timeout' } } }
                }
            };
            const mapped = mapS4Error(gatewayError);
            expect(mapped.status).toBe(502);
        });

        it('should map generic syntax bad requests without business codes to HTTP 400', () => {
            const badReqError = {
                response: {
                    status: 400,
                    data: { error: { message: { value: 'Bad Request: malformed JSON payload' } } }
                }
            };
            const mapped = mapS4Error(badReqError);
            expect(mapped.status).toBe(400);
        });

        it('should fall back to HTTP 500 for unexpected technical crashes or null inputs', () => {
            const techError = new Error('Unexpected null pointer exception');
            const mapped = mapS4Error(techError);
            expect(mapped.status).toBe(500);

            const nullMapped = mapS4Error(null);
            expect(nullMapped.status).toBe(500);
            expect(nullMapped.message).toContain('Unknown error');
        });

        it('should format informative explanation for OBJECTS_OBJREF_NOT_ASSIGNED_NO ABAP dumps', () => {
            const dumpError = {
                message: "<?xml version=\"1.0\" encoding=\"utf-8\"?><error><code>OBJECTS_OBJREF_NOT_ASSIGNED_NO</code><message>Runtime Error: 'OBJECTS_OBJREF_NOT_ASSIGNED_NO'</message></error>"
            };
            const mapped = mapS4Error(dumpError);
            expect(mapped.status).toBe(500);
            expect(mapped.code).toBe('OBJECTS_OBJREF_NOT_ASSIGNED_NO');
            expect(mapped.message).toContain('CX_SY_REF_IS_INITIAL');
            expect(mapped.message).toContain('DEPRECATED');
        });

        it('should format informative explanation for CX_SADL_ENTITY_CUD_DISABLED', () => {
            const cudError = {
                response: {
                    status: 405,
                    data: {
                        error: {
                            code: 'CX_SADL_ENTITY_CUD_DISABLED',
                            message: { value: 'Creating operations are disabled' }
                        }
                    }
                }
            };
            const mapped = mapS4Error(cudError);
            expect(mapped.code).toBe('CX_SADL_ENTITY_CUD_DISABLED');
            expect(mapped.message).toBe('SAP S/4HANA Backend Operation Disabled: Creating operations are disabled for this entity in the backend software stack (CX_SADL_ENTITY_CUD_DISABLED).');
        });

        it('should map HTTP 412 Precondition Failed to HTTP 409 Conflict with STALE_DATA code', () => {
            const preconditionError = {
                response: {
                    status: 412,
                    data: {
                        error: {
                            message: { value: 'Precondition Failed' }
                        }
                    }
                }
            };
            const mapped = mapS4Error(preconditionError);
            expect(mapped.status).toBe(409);
            expect(mapped.code).toBe('STALE_DATA');
            expect(mapped.message).toContain('changed by another user');
        });

        it('should map SAP ETag check failure to HTTP 409 Conflict and preserve original SAP code if present', () => {
            const etagError = {
                response: {
                    status: 412,
                    data: {
                        error: {
                            code: 'CX_SADL_ETAG_CHECK_FAILED',
                            message: { value: 'ETag condition check failed' }
                        }
                    }
                }
            };
            const mapped = mapS4Error(etagError);
            expect(mapped.status).toBe(409);
            expect(mapped.code).toBe('CX_SADL_ETAG_CHECK_FAILED');
            expect(mapped.message).toContain('changed by another user');
        });

        it('should map messages stating document was changed or modified by another user to HTTP 409 Conflict', () => {
            const changedError = new Error('Document was modified by another user in transaction VF02');
            const mapped = mapS4Error(changedError);
            expect(mapped.status).toBe(409);
            expect(mapped.code).toBe('STALE_DATA');
            expect(mapped.message).toBe('Document was modified by another user in transaction VF02');
        });

        it('should map HTTP 428 Precondition Required to HTTP 428 with PRECONDITION_REQUIRED code', () => {
            const requiredError = {
                response: {
                    status: 428,
                    data: {
                        error: {
                            message: { value: 'Precondition Required' }
                        }
                    }
                }
            };
            const mapped = mapS4Error(requiredError);
            expect(mapped.status).toBe(428);
            expect(mapped.code).toBe('PRECONDITION_REQUIRED');
            expect(mapped.message).toContain('Precondition (If-Match) is required');
        });
    });

    describe('mapS4Error with errors raised by an adapter (no S/4 response)', () => {
        it('keeps an explicit 4xx status and message, e.g. a fail-closed check', () => {
            const err = Object.assign(new Error('No plant resolved for orders due for delivery. Query failed closed.'), { status: 400 });
            expect(mapS4Error(err)).toMatchObject({ status: 400, message: err.message });
            const denied = Object.assign(new Error('Access denied.'), { status: 403, code: 'FORBIDDEN' });
            expect(mapS4Error(denied)).toMatchObject({ status: 403, code: 'FORBIDDEN' });
        });

        it('classifies an adapter error without a 4xx status as 500', () => {
            expect(mapS4Error(new Error('boom')).status).toBe(500);
            expect(mapS4Error(Object.assign(new Error('upstream'), { status: 502 })).status).toBe(500);
        });

        it('still classifies S/4 responses by their HTTP status, not by an error.status', () => {
            const err = Object.assign(new Error('Request failed'), { status: 400, response: { status: 503, data: {} } });
            expect(mapS4Error(err).status).toBe(503);
        });
    });
});
