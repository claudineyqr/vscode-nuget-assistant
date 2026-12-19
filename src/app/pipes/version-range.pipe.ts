import { Pipe, PipeTransform } from '@angular/core';

@Pipe({ name: 'versionRange', })
export class VersionRangePipe implements PipeTransform {
  transform(value: string): string {
    const trimmed = value.trim();
    if (!trimmed) {
      return '()';
    }

    const leftEnd = trimmed[0];
    const rightEnd = trimmed.at(-1);
    const hasBrackets = (leftEnd === '[' || leftEnd === '(') && (rightEnd === ']' || rightEnd === ')');
    if (!hasBrackets) {
      return `(>=${trimmed})`;
    }

    const remaining = trimmed.substring(1, trimmed.length - 1);
    const versions = remaining.split(',');
    if (versions.length === 1) {
      const exactVersion = versions[0].trim();
      if (!exactVersion) {
        return '()';
      }
      return leftEnd === '[' && rightEnd === ']' ? `(=${exactVersion})` : `(${exactVersion})`;
    }

    const minVersion = versions[0].trim();
    const maxVersion = versions[1].trim();

    const leftSign = this.getComparisonSign(leftEnd);
    const rightSign = this.getComparisonSign(rightEnd);

    let result = '';

    if (minVersion !== '') {
      result += leftSign + minVersion;

      if (maxVersion !== '') {
        result += ' && ';
      }
    }

    if (maxVersion !== '') {
      result += rightSign + maxVersion;
    }

    return `(${result})`;
  }

  private getComparisonSign(intervalSign: string | undefined): string {
    switch (intervalSign) {
      case '[':
        return '>=';
      case '(':
        return '>';
      case ']':
        return '<=';
      case ')':
        return '<';
      default:
        return '';
    }
  }
}
