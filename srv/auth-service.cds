// CAP Authentication Service
@(requires: 'any')
service AuthService {
    // Returns session information for the current user (the SAP session, or the mocked user in local development)
    function getUserInfo() returns {
        authenticated : Boolean;
        message       : String;
        username      : String;
        avatarInitials: String;
        system        : String;
        loginTimestamp: String;
        token         : String;
        scopes        : array of String;
        // Signed in, but the server restarted since and the session store does not have the SAP password: SAP calls
        // need it again (reauthenticate).
        sapPasswordRequired : Boolean;
    };

    // The write actions of every module and the app roles that may perform them. In database/hybrid role mode,
    // exact is true and roles are the live DB-granted roles (including Admin only when granted in DB); in mapped mode,
    // roles come from srv/auth/permissions.json without Admin (Admin may always act). Contains no user data.
    function getPermissions() returns array of {
        action : String;
        roles  : array of String;
        exact  : Boolean;
    };

    // Every UI route with the app roles that may open its page (open = true means any signed-in user; open = false with
    // empty roles fails closed), computed from live DB policy in database/hybrid mode or srv/auth/permissions.json in
    // mapped mode. Contains no user data. The CDS @requires of the services still enforce every request.
    function getRouteAccess() returns array of {
        route   : String;
        section : String;
        roles   : array of String;
        open    : Boolean;
    };

    // Sign-in with the user's own SAP user name and password. Always on in self-hosted production; elsewhere only when
    // the dev token issuer is opted in (HTTP 403 otherwise).
    action login(username : String, password : String) returns {
        authenticated : Boolean;
        message       : String;
        username      : String;
        avatarInitials: String;
        system        : String;
        loginTimestamp: String;
        token         : String;
        scopes        : array of String;
    };

    // Gives the signed-in session its SAP password again after a server restart (the password is never saved on a disk).
    // Only for the session's own user; checked by SAP and counted by the failed sign-in limit like login.
    action reauthenticate(password : String) returns {
        authenticated : Boolean;
        message       : String;
    };

    // Destroys the server-side SAP session and clears the HttpOnly session cookie. 503: the cookie is cleared, but the
    // saved session could not be deleted from the database.
    action logout() returns {
        authenticated : Boolean;
        message       : String;
    };
}
