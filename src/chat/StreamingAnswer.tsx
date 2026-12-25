// The reply while it is being written: finished blocks as they will stay, the
// last few words without their marks. See streamed.ts.
import { memo, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Markdown from 'react-native-markdown-display';

import { semibold, type, useThemedStyles, type Colors } from '@/src/theme';

import { createMarkdownStyles } from './markdownStyles';
import { plain, takeApart } from './streamed';

const Block = memo(function Block({ text }: { text: string }) {
  return <Markdown style={useThemedStyles(createMarkdownStyles)}>{text}</Markdown>;
});

export function StreamingAnswer({ text }: { text: string }) {
  const styles = useThemedStyles(createStyles);
  const markdown = useThemedStyles(createMarkdownStyles);
  const { blocks, lines, tail, code } = useMemo(() => takeApart(text), [text]);
  return (
    <View>
      {/* A finished block never changes, so its place in the list is its name. */}
      {blocks.map((block, i) => (
        <Block key={i} text={block} />
      ))}
      {lines ? <Block text={lines} /> : null}
      {code !== null ? <Text style={markdown.fence}>{code}</Text> : null}
      {tail ? (
        <Text style={styles.tail}>
          {plain(tail).map((run, i) => (
            <Text key={i} style={run.bold ? semibold : null}>
              {run.text}
            </Text>
          ))}
        </Text>
      ) : null}
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    // The last paragraph of a settled reply has this margin too.
    tail: { ...type.body, color: colors.ink, marginBottom: 10 },
  });
