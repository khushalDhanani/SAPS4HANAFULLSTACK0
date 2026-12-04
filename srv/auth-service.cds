// CAP Authentication Service
@(requires: 'any')
service AuthService {
    // Returns session information for the current user (XSUAA in deployed environments, dev user in local dev)
    function getUserInfo() returns {
        authenticated : Boolean;
        message       : String;
        username      : String;
        avatarInitials: String;
        system        : String;
        loginTimestamp: String;
        token         : String;
        scopes        : array of String;
    };

    // The write actions of every module and the app roles that may perform them (Admin always may), from
    // srv/auth/permissions.json: the UI disables a blocked action from this list. Contains no user data.
    function getPermissions() returns array of {
        action : String;
        roles  : array of String;
    };

    // Custom login action — strictly gated to local development when dev issuer is opted-in.
    // Disabled in deployed environments (HTTP 403) where XSUAA is enforced.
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

    // Destroys the server-side SAP session and clears the HttpOnly session cookie.
    action logout() returns {
        authenticated : Boolean;
        message       : String;
    };
}
