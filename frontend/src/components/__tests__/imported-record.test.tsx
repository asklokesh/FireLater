import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@/test/utils';
import { ImportedHistory } from '../ImportedHistory';
import { RecordAttachments } from '../RecordAttachments';
const fixture = vi.hoisted(() => ({get:vi.fn(), canUpload:false}));
vi.mock('@/lib/api',()=>({api:{get:fixture.get}}));
vi.mock('@/stores/auth',()=>({usePermission:()=>fixture.canUpload}));

describe('imported record evidence',()=>{
  beforeEach(()=>{fixture.get.mockReset();fixture.canUpload=false;});
  it('renders source identity, access classification and scalar field changes as text',async()=>{
    fixture.get.mockResolvedValue({data:{events:[{id:'log',source:'jira',sourceId:'c12',kind:'field',field:'Enabled',fromValue:false,toValue:0,author:'Former reviewer',occurredAt:'2025-01-01T00:00:00Z',restricted:true}]}});
    render(<ImportedHistory recordType="changes" id="parent"/>);
    const panel=await screen.findByRole('region',{name:'Imported history'});
    expect(panel).toHaveTextContent('false → 0');
    expect(panel).toHaveTextContent('Former reviewer');
    expect(panel).toHaveTextContent('jira c12');
    expect(panel).toHaveTextContent('Administrators');
    expect(panel).toHaveAttribute('data-assistant-private');
    expect(fixture.get).toHaveBeenCalledWith('/v1/changes/parent/import-history');
  });
  it('shows source provenance and file download affordance to a reader without offering a write',async()=>{
    fixture.get.mockResolvedValue({data:{attachments:[{id:'file',original_filename:'notes.pdf',file_size:1234,metadata:{legacyImport:{source:'servicenow',sourceId:'a7',author:'Legacy owner',occurredAt:'2024-02-09T01:02:00Z',internal:true}}}]}});
    render(<RecordAttachments entityType="request" id="parent"/>);
    expect(await screen.findByRole('button',{name:/notes.pdf/})).toHaveTextContent('Legacy owner');
    expect(screen.getByRole('region',{name:'Request attachments'})).toHaveTextContent('servicenow a7');
    expect(screen.queryByRole('button',{name:'Add file'})).toBeNull();
    expect(fixture.get).toHaveBeenCalledWith('/v1/attachments/request/parent');
  });
  it('offers uploads to record editors',async()=>{
    fixture.canUpload=true;fixture.get.mockResolvedValue({data:{attachments:[]}});
    render(<RecordAttachments entityType="change" id="parent"/>);
    expect(await screen.findByText('No files attached.')).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'Add file'})).toBeInTheDocument();
  });
});
