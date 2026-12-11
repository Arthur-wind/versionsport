import sys
import os
sys.path.insert(0, r'C:\Users\yzfen\Desktop')

try:
    from docx import Document
    
    # Find the docx file
    desktop_path = r'C:\Users\yzfen\Desktop'
    files = os.listdir(desktop_path)
    docx_files = [f for f in files if f.endswith('.docx') and not f.startswith('~$')]
    
    if docx_files:
        docx_path = os.path.join(desktop_path, docx_files[0])
        print(f"Reading file: {docx_files[0]}")
        print("=" * 50)
        
        try:
            doc = Document(docx_path)
            
            # Read all paragraphs
            for i, para in enumerate(doc.paragraphs):
                if para.text.strip():
                    print(f"{i+1}. {para.text}")
            
            # Read all tables
            if doc.tables:
                print("\n" + "=" * 50)
                print("TABLES:")
                for table_idx, table in enumerate(doc.tables):
                    print(f"\nTable {table_idx + 1}:")
                    for row in table.rows:
                        row_data = [cell.text.strip() for cell in row.cells]
                        print(" | ".join(row_data))
        
        except Exception as e:
            print(f"Error reading document: {e}")
    else:
        print("No .docx files found")

except ImportError:
    print("python-docx not available, trying alternative method...")
    import win32com.client
    
    word = win32com.client.Dispatch('Word.Application')
    word.Visible = False
    
    try:
        doc = word.Documents.Open(r'C:\Users\yzfen\Desktop\项目架构书.docx')
        text = doc.Content.Text
        
        # Write to file with UTF-8 encoding
        with open('doc_content.txt', 'w', encoding='utf-8') as f:
            f.write(text)
        
        print("Document content saved to doc_content.txt")
        
        doc.Close()
    except Exception as e:
        print(f"Error: {e}")
    finally:
        word.Quit()
