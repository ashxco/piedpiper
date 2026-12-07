const REPOSITORY = "ashxco/piedpiper";

/** Where visitors land when release info can't be loaded: the repository's releases page. */
export const RELEASES_URL = `https://github.com/${REPOSITORY}/releases`;

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}

export interface Release {
  tag_name: string;
  html_url: string;
  assets: ReleaseAsset[];
}

export async function fetchLatestRelease(): Promise<Release> {
  const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!response.ok) {
    throw new Error(`GitHub releases request failed with status ${response.status}`);
  }
  return (await response.json()) as Release;
}
