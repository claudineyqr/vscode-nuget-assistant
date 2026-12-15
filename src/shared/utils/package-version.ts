export function comparePackageVersions(left: string, right: string): number {
  const leftParts = parsePackageVersion(left);
  const rightParts = parsePackageVersion(right);
  const numericComparison = compareNumericSegments(leftParts.numeric, rightParts.numeric);
  return numericComparison !== 0 ? numericComparison : comparePrerelease(leftParts.prerelease, rightParts.prerelease);
}

function compareNumericSegments(left: number[], right: number[]): number {
  const maxLength = Math.max(left.length, right.length);
  for (let index = 0; index < maxLength; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return Math.sign(difference);
    }
  }
  return 0;
}

function comparePrerelease(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) {
    return Math.sign(right.length - left.length);
  }
  const maxLength = Math.max(left.length, right.length);
  for (let index = 0; index < maxLength; index++) {
    const tokenComparison = comparePrereleaseToken(left[index], right[index]);
    if (tokenComparison !== 0) {
      return tokenComparison;
    }
  }
  return 0;
}

function comparePrereleaseToken(left: string | undefined, right: string | undefined): number {
  if (left === right) {
    return 0;
  }
  if (left === undefined || right === undefined) {
    return left === undefined ? -1 : 1;
  }
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    return Math.sign(Number(left) - Number(right));
  }
  if (leftNumeric || rightNumeric) {
    return leftNumeric ? -1 : 1;
  }
  return Math.sign(left.localeCompare(right));
}

function parsePackageVersion(version: string): { numeric: number[]; prerelease: string[] } {
  const withoutBuild = version.trim().split('+')[0];
  const hyphenIndex = withoutBuild.indexOf('-');
  const mainPart = hyphenIndex >= 0 ? withoutBuild.slice(0, hyphenIndex) : withoutBuild;
  const prereleasePart = hyphenIndex >= 0 ? withoutBuild.slice(hyphenIndex + 1) : '';
  const numeric = mainPart.split('.').map((segment) => {
    const parsed = Number.parseInt(segment, 10);
    return Number.isNaN(parsed) ? 0 : parsed;
  });
  const prerelease = prereleasePart ? prereleasePart.split('.') : [];
  return { numeric, prerelease };
}
