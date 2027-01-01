#ifndef INCLUDED_OutpostLookout_H
#define INCLUDED_OutpostLookout_H

class SuiPageData;

// Only a page received through the existing server UI manager can open a view.
// There is no command, script, URL or exported web setter for a camera position.
namespace OutpostLookout
{
    void opened(SuiPageData const &page);
    void closed(int pageId);
    void cancel();
}

#endif
