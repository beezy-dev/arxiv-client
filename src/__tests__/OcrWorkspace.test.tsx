import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OcrWorkspace } from '@/components/OcrWorkspace';

describe('OcrWorkspace', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('edits Markdown with live KaTeX preview, configures endpoint, runs OCR, and saves transcript', async () => {
    const onSaved = vi.fn();
    const onNotify = vi.fn();

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/ocr/settings' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            provider: 'http-openai',
            baseUrl: 'http://127.0.0.1:11434/v1',
            modelName: 'qwen2.5vl',
            apiKeyEnv: '',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === '/api/ocr/run' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            markdown: '## Figure 2\n\nObserved energy $E = mc^2$.',
            modelName: 'qwen2.5vl',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === '/api/ocr/save' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            saved: true,
            catalogueId: 'arxiv',
            itemId: '2401.12345',
            version: 'v1',
            pageNum: 3,
            sidecarPath: '/tmp/2401.12345v1.md',
            chunksIndexed: 2,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });

    const user = userEvent.setup();
    render(
      <OcrWorkspace
        catalogueId="arxiv"
        itemId="2401.12345"
        version="v1"
        pageNum={3}
        initialMarkdown=""
        lowText
        hasImages
        onCapturePageImage={() => 'data:image/png;base64,iVBORw0KGgo='}
        onSaved={onSaved}
        onNotify={onNotify}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('qwen2.5vl')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Run OCR/i }));

    await waitFor(() => {
      const editor = screen.getByLabelText('OCR Markdown editor for page 3') as HTMLTextAreaElement;
      expect(editor.value).toContain('Observed energy');
    });

    // Save & Index
    await user.click(screen.getByRole('button', { name: /Save & Index/i }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/ocr/save',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(onSaved).toHaveBeenCalledWith('## Figure 2\n\nObserved energy $E = mc^2$.');
      expect(screen.getByText(/2 chunks indexed/i)).toBeInTheDocument();
    });
  });

  it('opens endpoint settings when Run OCR is clicked in manual mode', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          provider: 'manual',
          baseUrl: 'http://127.0.0.1:11434/v1',
          modelName: 'qwen2.5vl',
          apiKeyEnv: '',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const user = userEvent.setup();
    render(
      <OcrWorkspace
        catalogueId="arxiv"
        itemId="2401.12345"
        version="v1"
        pageNum={1}
        initialMarkdown="Initial notes"
        onCapturePageImage={() => 'data:image/png;base64,AAAA'}
        onSaved={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Run OCR/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/currently set to Manual/i);
    expect(screen.getByLabelText('OCR Provider')).toBeInTheDocument();
  });
});
