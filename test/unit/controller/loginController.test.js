/**
 * Unit Tests for Login Controller
 * (app/fiori-app/webapp/controller/Login.controller.js)
 */

let LoginControllerClass;
let mockAuthService;
let mockMessageToast;
let mockValueState;
let mockLoginPerformanceDiagnostics;

describe("Login.controller Unit Tests", () => {
    let controller;
    let mockView;
    let mockViewModel;
    let mockComponent;
    let mockRouter;
    let mockResourceBundle;
    let mockUserInput;
    let mockPassInput;

    beforeAll(() => {
        mockValueState = {
            None: "None",
            Error: "Error",
            Warning: "Warning",
            Success: "Success"
        };

        mockMessageToast = {
            show: jest.fn()
        };
        mockLoginPerformanceDiagnostics = {
            markReloadStart: jest.fn()
        };

        mockAuthService = {
            getModel: jest.fn(() => ({
                getProperty: jest.fn((path) => path === "/savedUsername" ? "khushal" : null)
            })),
            isAuthenticated: jest.fn(),
            login: jest.fn(),
            logout: jest.fn()
        };

        // Setup sap.ui.define mock to load the real controller definition
        const savedSap = global.sap;
        global.sap = {
            ui: {
                define: (deps, factory) => {
                    const MockController = {
                        extend: (name, proto) => {
                            function Controller() {
                                if (proto) {
                                    Object.assign(this, proto);
                                }
                            }
                            return Controller;
                        }
                    };

                    const MockJSONModel = function (initialData) {
                        this.data = { ...initialData };
                        this.getProperty = jest.fn((path) => {
                            const key = path.replace(/^\//, "");
                            return this.data[key];
                        });
                        this.setProperty = jest.fn((path, val) => {
                            const key = path.replace(/^\//, "");
                            this.data[key] = val;
                        });
                        this.getData = jest.fn(() => this.data);
                    };

                    const MockCoreLibrary = {
                        ValueState: mockValueState
                    };

                    LoginControllerClass = factory(
                        MockController,
                        MockJSONModel,
                        MockCoreLibrary,
                        mockMessageToast,
                        mockAuthService,
                        mockLoginPerformanceDiagnostics
                    );
                }
            }
        };

        require("../../../app/fiori-app/webapp/controller/Login.controller.js");
        global.sap = savedSap;
    });

    beforeEach(() => {
        jest.clearAllMocks();

        mockViewModel = {
            data: {
                username: "",
                password: "",
                rememberMe: true,
                isBusy: false,
                hasError: false,
                errorMessage: "",
                usernameState: "None",
                usernameStateText: "",
                passwordState: "None",
                passwordStateText: ""
            },
            getProperty: jest.fn((path) => {
                const key = path.replace(/^\//, "");
                return mockViewModel.data[key];
            }),
            setProperty: jest.fn((path, val) => {
                const key = path.replace(/^\//, "");
                mockViewModel.data[key] = val;
            }),
            getData: jest.fn(() => mockViewModel.data)
        };

        mockUserInput = {
            getValue: jest.fn(() => ""),
            setValue: jest.fn()
        };

        mockPassInput = {
            getValue: jest.fn(() => ""),
            setValue: jest.fn()
        };

        mockView = {
            getModel: jest.fn((name) => name === "loginView" ? mockViewModel : null),
            setModel: jest.fn()
        };

        mockRouter = {
            navTo: jest.fn(),
            getRoute: jest.fn(() => ({
                attachPatternMatched: jest.fn()
            }))
        };

        mockResourceBundle = {
            getText: jest.fn((key, args) => {
                if (key === "loginErrorRequired") return "Username and password are required.";
                if (key === "loginErrorAuth") return "Authentication failed: Invalid username or password.";
                if (key === "loginSuccessMsg") return `Authentication successful. Welcome, ${args ? args[0] : ""}!`;
                return key;
            })
        };

        mockComponent = {
            getRouter: jest.fn(() => mockRouter),
            getModel: jest.fn((name) => {
                if (name === "i18n") {
                    return { getResourceBundle: () => mockResourceBundle };
                }
                return null;
            })
        };

        controller = new LoginControllerClass();
        controller.getView = jest.fn(() => mockView);
        controller.getOwnerComponent = jest.fn(() => mockComponent);
        controller.byId = jest.fn((id) => {
            if (id === "inputUsername") return mockUserInput;
            if (id === "inputPassword") return mockPassInput;
            return null;
        });
    });

    test("onInit puts the saved username in the loginView model", () => {
        controller.onInit();

        const [model, name] = mockView.setModel.mock.calls[0];
        expect(name).toBe("loginView");
        expect(model.data.username).toBe("khushal");
    });

    test("onInputChange should sync control values to view model and reset error states", () => {
        mockUserInput.getValue.mockReturnValue("khushal");
        mockPassInput.getValue.mockReturnValue("secret123");

        controller.onInputChange();

        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/username", "khushal");
        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/password", "secret123");
        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/hasError", false);
    });

    test("onLogin sends one sign-in while the first is still with SAP, and another after it was refused", async () => {
        mockUserInput.getValue.mockReturnValue("khushal");
        mockPassInput.getValue.mockReturnValue("made-up-pw");
        let refuse;
        mockAuthService.login.mockReturnValue(new Promise((_, reject) => { refuse = reject; }));

        controller.onLogin();
        controller.onLogin();
        expect(mockAuthService.login).toHaveBeenCalledTimes(1);

        refuse(new Error("Invalid username or password."));
        await new Promise((r) => setImmediate(r));
        controller.onLogin();
        expect(mockAuthService.login).toHaveBeenCalledTimes(2);
        refuse(new Error("done"));
    });

    test("onLogin should reject if username is empty", () => {
        mockUserInput.getValue.mockReturnValue("");
        mockPassInput.getValue.mockReturnValue("pass");
        mockViewModel.data.username = "";
        mockViewModel.data.password = "pass";

        controller.onLogin();

        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/usernameState", "Error");
        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/hasError", true);
        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/errorMessage", "Username and password are required.");
        expect(mockAuthService.login).not.toHaveBeenCalled();
    });

    test("onLogin should reject if password is empty", () => {
        mockUserInput.getValue.mockReturnValue("khushal");
        mockPassInput.getValue.mockReturnValue("");
        mockViewModel.data.username = "khushal";
        mockViewModel.data.password = "";

        controller.onLogin();

        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/passwordState", "Error");
        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/hasError", true);
        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/errorMessage", "Username and password are required.");
        expect(mockAuthService.login).not.toHaveBeenCalled();
    });

    test("onLogin should read live control values before blur (Enter key submission)", async () => {
        // Simulating the exact bug: model is empty because user pressed Enter inside password field
        mockViewModel.data.username = "khushal";
        mockViewModel.data.password = ""; // model empty

        // But control has value
        mockUserInput.getValue.mockReturnValue("khushal");
        mockPassInput.getValue.mockReturnValue("khushal");

        mockAuthService.login.mockResolvedValue({ username: "khushal" });

        controller.onLogin();

        // Model was synced with control value
        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/password", "khushal");
        expect(mockAuthService.login).toHaveBeenCalledWith("khushal", "khushal", true);

        // Await promise microtask
        await new Promise(process.nextTick);

        expect(mockPassInput.setValue).toHaveBeenCalledWith("");
        expect(mockRouter.navTo).toHaveBeenCalledWith("dashboard", {}, true);
    });

    test("onLogin reloads the page after login so OData V4 models drop a cached 401 $metadata (deep link before login)", async () => {
        mockUserInput.getValue.mockReturnValue("khushal");
        mockPassInput.getValue.mockReturnValue("khushal");
        mockAuthService.login.mockResolvedValue({ username: "khushal" });
        global.window = { location: { hash: "le/orders-due", reload: jest.fn() } };
        try {
            controller.onLogin();
            await new Promise(process.nextTick);
            expect(global.window.location.reload).toHaveBeenCalled();
            expect(global.window.location.hash).toBe("dashboard");
            expect(mockLoginPerformanceDiagnostics.markReloadStart).toHaveBeenCalled();
            expect(mockRouter.navTo).not.toHaveBeenCalled();
        } finally {
            delete global.window;
        }
    });

    test("onLogin returns to the page the user was on when the session ended (SD-05)", async () => {
        mockUserInput.getValue.mockReturnValue("khushal");
        mockPassInput.getValue.mockReturnValue("khushal");
        mockAuthService.login.mockResolvedValue({ username: "khushal" });
        mockAuthService.takeReturnHash = jest.fn(() => "mm/purchase-orders");
        global.window = { location: { hash: "login", reload: jest.fn() } };
        try {
            controller.onLogin();
            await new Promise(process.nextTick);
            expect(mockAuthService.takeReturnHash).toHaveBeenCalledTimes(1);
            expect(global.window.location.hash).toBe("mm/purchase-orders");
            expect(global.window.location.reload).toHaveBeenCalled();
        } finally {
            delete global.window;
            delete mockAuthService.takeReturnHash;
        }
    });

    test("onLogin should handle authentication failure cleanly", async () => {
        mockUserInput.getValue.mockReturnValue("khushal");
        mockPassInput.getValue.mockReturnValue("wrongpass");
        mockAuthService.login.mockRejectedValue(new Error("Invalid credentials"));

        controller.onLogin();

        // Flush all microtasks
        await new Promise(process.nextTick);

        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/isBusy", false);
        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/hasError", true);
        expect(mockViewModel.setProperty).toHaveBeenCalledWith("/errorMessage", "Invalid credentials");
    });
});
