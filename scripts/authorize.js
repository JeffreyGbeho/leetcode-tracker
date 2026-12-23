let dataConfig = {};

/**
 * Get github's access token.
 * @param {*} code
 */
async function getAccessToken(code) {
  try {
    const response = await fetch(dataConfig.ACCESS_TOKEN_URL, {
      method: "POST",
      headers: dataConfig.HEADER,
      body: JSON.stringify({
        client_id: dataConfig.CLIENT_ID,
        client_secret: dataConfig.CLIENT_SECRET,
        code: code,
      }),
    });

    if (!response.ok) {
      return;
    }

    const data = await response.json();
    if (!data?.access_token) {
      return;
    }

    await getUserInfo(data.access_token);
  } catch (_) {
    // Ignore OAuth network/parse errors gracefully
  }
}

/**
 * Get github's user informations with the access token and save them in the local storage.
 * @param {*} accessToken
 */
async function getUserInfo(accessToken) {
  const response = await fetch(dataConfig.USER_INFO_URL, {
    method: "GET",
    headers: {
      ...dataConfig.HEADER,
      Authorization: `token ${accessToken}`,
    },
  });

  if (!response.ok) {
    return;
  }

  const data = await response.json();
  if (!data?.login) {
    return;
  }

  await chrome.runtime.sendMessage({
    type: "saveUserInfos",
    token: accessToken,
    username: data.login,
  });

  try {
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete("code");
    cleanUrl.searchParams.delete("iss");
    window.history.replaceState({}, document.title, cleanUrl.toString());
  } catch (_) {
    // Ignore history cleanup errors
  }

  try {
    await chrome.runtime.sendMessage({ type: "authCompleted" });
  } catch (_) {
    // Ignore notification errors
  }
}

/**
 * Retrieve config file from the background script.
 */
if (window.location.host === "github.com") {
  const code = new URLSearchParams(window.location.search).get("code");

  if (code) {
    chrome.runtime.sendMessage({ type: "getDataConfig" }).then((response) => {
      dataConfig = response;

      getAccessToken(code);
    });
  }
}
