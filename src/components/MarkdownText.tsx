/**
 * 轻量 Markdown 渲染：只处理 AI 回复里真正会出现的写法，不引入第三方解析库。
 *
 * 支持：# 标题、- / * / • 列表、1. 序号、> 引用、--- 分隔线、**加粗**、`行内代码`。
 * 用户自己的消息保持纯文本（用户不会手写 Markdown）。
 */
import { StyleSheet, Text, View } from 'react-native';
import { palette, radius, spacing, typography } from '../constants/theme';

type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'bullet'; text: string }
  | { kind: 'ordered'; marker: string; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'divider' }
  | { kind: 'paragraph'; text: string };

const BULLET_RE = /^\s*[-*•·]\s+(.*)$/;
const ORDERED_RE = /^\s*(\d{1,2})[.、)]\s+(.*)$/;
const HEADING_RE = /^\s*#{1,6}\s+(.*)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const DIVIDER_RE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;

function toBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;

    if (DIVIDER_RE.test(line)) {
      blocks.push({ kind: 'divider' });
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({ kind: 'heading', text: heading[1] });
      continue;
    }
    const ordered = ORDERED_RE.exec(line);
    if (ordered) {
      blocks.push({ kind: 'ordered', marker: ordered[1], text: ordered[2] });
      continue;
    }
    const bullet = BULLET_RE.exec(line);
    if (bullet) {
      blocks.push({ kind: 'bullet', text: bullet[1] });
      continue;
    }
    const quote = QUOTE_RE.exec(line);
    if (quote) {
      blocks.push({ kind: 'quote', text: quote[1] });
      continue;
    }
    // 普通行接到上一段后面：模型常在段落里硬换行，逐行成段会读起来很碎
    const last = blocks[blocks.length - 1];
    if (last && last.kind === 'paragraph') {
      last.text = `${last.text} ${line.trim()}`;
    } else {
      blocks.push({ kind: 'paragraph', text: line.trim() });
    }
  }

  return blocks;
}

/** 行内标记：**加粗** 与 `代码`，其余按原样输出 */
function renderInline(text: string, onUserBubble: boolean) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter((p) => p.length > 0);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <Text key={`b-${i}`} style={[styles.bold, onUserBubble ? styles.onUser : null]}>
          {part.slice(2, -2)}
        </Text>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <Text key={`c-${i}`} style={[styles.code, onUserBubble ? styles.codeOnUser : null]}>
          {part.slice(1, -1)}
        </Text>
      );
    }
    return part;
  });
}

export function MarkdownText({ content, onUserBubble = false }: { content: string; onUserBubble?: boolean }) {
  if (!content) return null;
  const blocks = toBlocks(content);
  // 纯文本一条到底时不必包 View，少一层布局
  if (blocks.length === 1 && blocks[0].kind === 'paragraph' && !/[**`]/.test(content)) {
    return (
      <Text style={[styles.body, onUserBubble ? styles.onUser : null]}>
        {blocks[0].text}
      </Text>
    );
  }

  return (
    <View style={styles.wrap}>
      {blocks.map((block, i) => {
        if (block.kind === 'divider') {
          return <View key={`d-${i}`} style={[styles.divider, onUserBubble ? styles.dividerOnUser : null]} />;
        }
        if (block.kind === 'heading') {
          return (
            <Text key={`h-${i}`} style={[styles.heading, onUserBubble ? styles.onUser : null]}>
              {renderInline(block.text, onUserBubble)}
            </Text>
          );
        }
        if (block.kind === 'bullet') {
          return (
            <View key={`u-${i}`} style={styles.listRow}>
              <Text style={[styles.marker, onUserBubble ? styles.onUser : null]}>•</Text>
              <Text style={[styles.body, styles.listText, onUserBubble ? styles.onUser : null]}>
                {renderInline(block.text, onUserBubble)}
              </Text>
            </View>
          );
        }
        if (block.kind === 'ordered') {
          return (
            <View key={`o-${i}`} style={styles.listRow}>
              <Text style={[styles.marker, styles.orderMarker, onUserBubble ? styles.onUser : null]}>{block.marker}.</Text>
              <Text style={[styles.body, styles.listText, onUserBubble ? styles.onUser : null]}>
                {renderInline(block.text, onUserBubble)}
              </Text>
            </View>
          );
        }
        if (block.kind === 'quote') {
          return (
            <View key={`q-${i}`} style={[styles.quote, onUserBubble ? styles.quoteOnUser : null]}>
              <Text style={[styles.body, styles.quoteText, onUserBubble ? styles.onUser : null]}>
                {renderInline(block.text, onUserBubble)}
              </Text>
            </View>
          );
        }
        return (
          <Text key={`p-${i}`} style={[styles.body, onUserBubble ? styles.onUser : null]}>
            {renderInline(block.text, onUserBubble)}
          </Text>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  body: { ...typography.body, fontSize: 14, lineHeight: 21, color: palette.text },
  onUser: { color: '#17130A' },
  bold: { fontWeight: '700' },
  code: {
    ...typography.mono,
    fontSize: 13,
    color: palette.amber,
    backgroundColor: 'rgba(240,168,49,0.12)',
  },
  codeOnUser: { color: '#3B2A08', backgroundColor: 'rgba(23,19,10,0.12)' },
  heading: { fontSize: 15, lineHeight: 22, fontWeight: '800', color: palette.text },
  listRow: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
  marker: { fontSize: 14, lineHeight: 21, color: palette.amber, fontWeight: '700' },
  orderMarker: { minWidth: 16 },
  listText: { flex: 1 },
  quote: {
    borderLeftWidth: 2,
    borderLeftColor: 'rgba(240,168,49,0.5)',
    paddingLeft: spacing.sm,
    borderRadius: radius.sm,
  },
  quoteOnUser: { borderLeftColor: 'rgba(23,19,10,0.4)' },
  quoteText: { color: palette.textDim },
  divider: { height: 1, backgroundColor: 'rgba(244,239,230,0.12)', marginVertical: 2 },
  dividerOnUser: { backgroundColor: 'rgba(23,19,10,0.14)' },
});
