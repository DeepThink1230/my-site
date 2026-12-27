export const editableFields = {
  welcome: { label: '首页欢迎语', limit: 100 },
  motto: { label: '首页标语', limit: 120 },
  petGreeting: { label: '小鲸鱼问候语', limit: 120 },
};

export const sharedTextScope = '@site';
export const pageTextLimit = 6000;

export function normalizeTextPage(value) {
  if (typeof value !== 'string' || value.length > 500 || !/^\/(?!\/)[^?#\\\s]*$/.test(value)) return null;
  if (value === '/') return value;
  return value.replace(/\/+$/, '') + '/';
}
